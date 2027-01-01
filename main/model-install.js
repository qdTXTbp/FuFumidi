'use strict';
// Local transaction. The only paths eligible for recovery come from the
// shipped file list, never from JSON in a downloaded model.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function transaction(root, paths) {
  root = path.resolve(root);
  const files = paths.map(rel=>{
    const dest = path.resolve(root,rel);
    const name = path.relative(root,dest);
    if (!name || path.isAbsolute(name) || name.split(path.sep).includes('..') || /[:\0]/.test(name))
      throw Error('模型路径无效');
    return {name,dest,pending:dest+'.pending',backup:dest+'.fufu-backup'};
  });
  if (!files.length || new Set(files.flatMap(f=>[f.dest,f.pending,f.backup].map(p=>p.toLowerCase()))).size!==files.length*3) throw Error('模型清单无效');
  const indexOf=new Map(files.map((file,i)=>[file.dest,i]));
  const id = crypto.createHash('sha256').update(JSON.stringify(files.map(f=>f.name))).digest('hex').slice(0,20);
  const journal=path.join(root,'.install-'+id+'.json');
  function inspect(file) {
    const st = fs.lstatSync(file,{throwIfNoEntry:false});
    if(st&&(!st.isFile()||st.nlink!==1))throw Error('安装目录中存在冲突文件');
    return st;
  }
  function checkDir(dir) {
    for(let p=dir; ;p=path.dirname(p)){
      const s=fs.lstatSync(p,{throwIfNoEntry:false});
      if(s&&!s.isDirectory()) throw Error('安装目录不能是链接');
      if(p===root)break;
    }
  }
  const stageFor = (name) => {
    if (!name) return '';
    if (typeof name!=='string' || !new RegExp('^\\.install-'+id+'-[a-zA-Z0-9]{6}$').test(name))
      throw Error('模型暂存记录异常');
    const dir=path.join(root,name);
    checkDir(dir);
    return dir;
  };
  const pendingFor=(index,stage)=>stage ? path.join(stage,String(index)) : files[index].pending;

  function recover() {
    checkDir(root);
    if (!inspect(journal)) return;
    const state=JSON.parse(fs.readFileSync(journal,'utf8'));
    if(!Array.isArray(state.rows)||!state.rows.length||state.rows.length>files.length||
       new Set(state.rows.map(r=>r?.index)).size!==state.rows.length||typeof state.committed!=='boolean'||
       !state.rows.every(row=>row && Number.isInteger(row.index)&&files[row.index]&&typeof row.had==='boolean'))
      throw Error('模型安装记录异常');
    const stage=stageFor(state.stage);
    if (state.preparing && (!stage || state.committed)) throw Error('模型安装记录异常');
    // During extraction no live path has been switched. A failed or
    // interrupted extraction may only clean its own staging files.
    if (!state.preparing) for (const {index,had} of state.rows.slice().reverse()){
      const {dest,backup}=files[index];
      checkDir(path.dirname(dest));
      const saved=inspect(backup);
      if (state.committed) {
        if (saved && had)fs.unlinkSync(backup);
        continue;
      }
      const pending=pendingFor(index,stage);
      if ((saved || !had) && !inspect(pending) && inspect(dest))fs.renameSync(dest,pending);
      if (saved && had) {
        if (inspect(dest)) throw Error('目标文件已被更改，保留安装备份等待恢复');
        fs.renameSync(backup,dest);
      }
    }
    if(stage){
      for(const row of state.rows) {
        const candidate=pendingFor(row.index,stage);
        if(inspect(candidate))fs.unlinkSync(candidate);
      }
      try{fs.rmdirSync(stage);}catch(error){if(!['ENOENT','ENOTEMPTY'].includes(error.code))throw error;}
    }
    fs.unlinkSync(journal);
  }

  function mark(rows,committed,stage,preparing=false) {
    const tmp=journal+'.'+crypto.randomBytes(8).toString('hex')+'.tmp';
    const body={rows,committed,...(stage?{stage:path.basename(stage),preparing}:{})};
    const file=fs.openSync(tmp,'wx');
    try {
      try {
        fs.writeFileSync(file,JSON.stringify(body));
        fs.fsyncSync(file);
      } finally { fs.closeSync(file); }
      fs.renameSync(tmp,journal);
    } finally {
      try{fs.unlinkSync(tmp);}catch{/* The atomic move consumed the temporary name. */}
    }
  }

  function prepareTree() {
    checkDir(root);
    if(inspect(journal)) throw Error('模型尚有未完成的安装');
    const rows=files.map(({dest,backup,pending},index)=>{
      checkDir(path.dirname(dest));
      inspect(pending); // Never overwrite an unrelated .pending or a link.
      if(inspect(backup))throw Error('目标尚有安装备份');
      return {index,had:!!inspect(dest)};
    });
    const stage=fs.mkdtempSync(path.join(root,'.install-'+id+'-'));
    try { mark(rows,false,stage,true); }
    catch (error) { try{fs.rmdirSync(stage);}catch{} throw error; }
    return {pathAt:index=>pendingFor(index,stage),finish:check=>apply(rows,check,stage)};
  }

  function apply(rows,check,stage) {
    check();
    mark(rows,false,stage);
    try {
      for(const {index,had} of rows) {
        check();
        const {dest,backup}=files[index];
        const pending=pendingFor(index,stage);
        checkDir(path.dirname(dest));
        if(!inspect(pending)||inspect(backup)||!!inspect(dest)!==had)throw Error('安装期间目标已变更，请重试');
        if(had)fs.renameSync(dest,backup);
        fs.renameSync(pending,dest);
      }
      check();
      mark(rows,true,stage);
    } catch(error) {
      recover();
      throw error;
    }
    try { recover(); } catch { /* Retry committed backup cleanup on next install. */ }
  }
  function commit(parts,check=()=>{}) {
    checkDir(root);
    const rows=parts.map(rel=>{
      const index=indexOf.get(path.resolve(root,rel))??-1;
      if(index<0)throw Error('模型清单外的文件');
      const {dest,backup,pending}=files[index];
      checkDir(path.dirname(dest));
      if(!inspect(pending)||inspect(backup))throw Error('安装暂存文件缺失或目标忙');
      return {index,had:!!inspect(dest)};
    });
    if(!rows.length)return;
    if(new Set(rows.map(r=>r.index)).size!==rows.length)throw Error('模型清单包含重复文件');
    if(inspect(journal))throw Error('模型尚有未完成的安装');
    apply(rows,check);
  }
  return {recover,commit,prepareTree,checkPaths:()=>files.forEach(f=>checkDir(path.dirname(f.dest)))};
}

// The staging directory lives on the destination volume. Renames are
// space-neutral, while a cross-device import needs an entire second copy.
function ensureSpace(target,bytes){
  const stats=fs.statfsSync(target);
  const free=Number(stats.bavail)*Number(stats.bsize);
  const required=Math.ceil(bytes*1.05);
  if (required>free)throw Object.assign(Error('安装盘磁盘空间不足，请清理空间或更改模型目录后重试'),
    {code:'ENOSPC',required,free});
}

async function installTree(source,dest,{check=()=>{},parts,validate}={}) {
  const paths=[];
  const here=fs.lstatSync(source);
  if(!here.isDirectory() || path.resolve(source)===path.resolve(dest))throw Error('解包目录不能是链接或目标目录');
  function visit(folder,prefix='') {
    for(const entry of fs.readdirSync(folder,{withFileTypes:true})){
      const rel=path.join(prefix,entry.name);
      if(entry.isDirectory())visit(path.join(folder,entry.name),rel);
      else if(entry.isFile() && !/\.pending$|\.fufu-backup$|^\.install-/i.test(entry.name))paths.push(rel);
      else throw Error('压缩包包含无效的模型文件');
    }
  }
  visit(source);
  paths.sort();
  const byName=parts && new Map(parts.map(f=>[path.normalize(f.name),f]));
  if(parts && (paths.length!==parts.length || paths.some(rel=>!byName.has(rel)) || !validate))
    throw Error('压缩包与模型清单不一致');
  const tx=transaction(dest,paths);
  tx.checkPaths();tx.recover();
  fs.mkdirSync(dest,{recursive:true});
  const inputs=paths.map(rel=>{
    const file=path.join(source,rel);
    const st=fs.lstatSync(file);
    if(!st.isFile()||st.nlink!==1)throw Error('压缩包包含无效的模型文件');
    return {file,size:st.size};
  });
  const total=inputs.reduce((sum,f)=>sum+f.size,0);
  if(here.dev!==fs.statSync(dest).dev)ensureSpace(dest,total);
  const stage=tx.prepareTree();
  try {
    for(const [index,rel] of paths.entries()) {
      check();
      const {file,size}=inputs[index], tmp=stage.pathAt(index);
      fs.mkdirSync(path.dirname(path.join(dest,rel)),{recursive:true});
      try { await fs.promises.rename(file,tmp); }
      catch(error){
        if(error.code!=='EXDEV')throw error;
        ensureSpace(dest,size);
        await fs.promises.copyFile(file,tmp,fs.constants.COPYFILE_EXCL);
      }
      if(fs.statSync(tmp).size!==size || (parts && !await validate(tmp,byName.get(rel))))
        throw Error('模型文件校验失败 '+rel);
    }
    stage.finish(check);
    return total;
  }catch(error){
    tx.recover();
    throw error;
  }
}
module.exports={transaction,installTree};
