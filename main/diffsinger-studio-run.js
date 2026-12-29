'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {check}=require('./diffsinger-studio-paths');

function killTree(child) {
  if (!child.pid || child.exitCode!=null || child.signalCode) return;
  if (process.platform==='win32') {
    const exe=path.join(process.env.SystemRoot,'System32','taskkill.exe');
    const kill=spawn(exe,['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});
    kill.on('error',()=>child.kill());
    kill.on('close',code=>{if(code)child.kill();});
  } else {
    child.kill('SIGTERM');
  }
}

// All arguments are produced here. Never forward executable flags, command
// strings or environment variables supplied by the renderer.
async function runStudio({engineDir,Paths}, {python,request,runtimeEnv}, signal, progress) {
  signal.throwIfAborted();
  const script=path.join(engineDir(),'diffsinger','studio','cli.py');
  check((await fs.stat(script)).isFile(),'STUDIO_NOT_INSTALLED');
  const temp=await fs.realpath(Paths.tempDir());
  const dir=await fs.mkdtemp(path.join(temp,'ds-studio-'));
  const cancelFile=path.join(dir,'cancel');
  const file=path.join(dir,'request.json');
  try {
    await fs.writeFile(file,JSON.stringify({...request,cancelFile}),{flag:'wx',mode:0o600});
    signal.throwIfAborted();
    const env={...(runtimeEnv || process.env),TEMP:dir,TMP:dir,TMPDIR:dir,
      MPLCONFIGDIR:dir,NUMBA_CACHE_DIR:dir,PYTHONDONTWRITEBYTECODE:'1',PYTHONNOUSERSITE:'1',
      OMP_NUM_THREADS:'2',MKL_NUM_THREADS:'2',OPENBLAS_NUM_THREADS:'2',MPLBACKEND:'Agg',
      HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1'};
    for (const key of Object.keys(env)) {
      if (/^(?:PYTHONHOME|PYTHONSTARTUP|PYTHONINSPECT)$/i.test(key) ||
          /^(?:.*_(?:TOKEN|API_KEY|SECRET|PASSWORD)|AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY)$/i.test(key) ||
          (!runtimeEnv && /^PYTHONPATH$/i.test(key))) delete env[key];
    }
    return await new Promise((resolve,reject)=>{
      const child=spawn(python,[runtimeEnv?'-s':'-I','-B','-X','utf8',script,'--request',file],
        {cwd:dir,env,windowsHide:true,shell:false,stdio:['ignore','pipe','pipe']});
      let result, error, timer, buffer='', tail='';
      const cancel=()=>{
        // Cooperate first. The CLI checks this between files and while
        // monitoring subprocesses, and owns its checkpoint flush and teardown.
        fs.writeFile(cancelFile,'',{flag:'wx'}).catch(()=>killTree(child));
        timer=setTimeout(()=>killTree(child),15000);
        timer.unref();
      };
      signal.addEventListener('abort',cancel,{once:true});
      child.stderr.setEncoding('utf8');
      child.stderr.on('data',chunk=>{tail=(tail+chunk).slice(-1800);});
      child.stdout.setEncoding('utf8');
      child.stdout.on('data',chunk=>{
        if(error)return;
        buffer+=chunk;
        try {
          check(buffer.length<1024**2,'BAD_CLI_OUTPUT');
          let end;
          while((end=buffer.indexOf('\n'))>=0) {
            const line=buffer.slice(0,end).trimEnd();
            buffer=buffer.slice(end+1);
            if(line.startsWith('###PROGRESS ')) {
              const {stage,done,total,message}=JSON.parse(line.slice(12));
              if(typeof stage==='string' && Number.isFinite(done) && Number.isFinite(total)) {
                progress({stage:stage.slice(0,80),done,total,message:String(message || stage).slice(0,600)});
              }
            } else if(line.startsWith('###RESULT ')) {
              check(!result,'BAD_CLI_OUTPUT');
              result=JSON.parse(line.slice(10));
            }
          }
        } catch(e) {error=e;killTree(child);}
      });
      child.on('error',e=>{error=e;});
      child.on('close',code=>{
        signal.removeEventListener('abort',cancel);
        clearTimeout(timer);
        if(error) return reject(error);
        if(result && typeof result.ok==='boolean' && (!result.ok || code===0))return resolve(result);
        reject(Object.assign(Error(tail.trim().slice(-600) || 'STUDIO_EXIT '+code),{code:'STUDIO_EXIT'}));
      });
    });
  } finally {
    // Only this mkdtemp directory is ours. Never recursively clean the project.
    if(path.dirname(dir)===temp && /^ds-studio-[\w-]{6}$/.test(path.basename(dir))) {
      await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
    }
  }
}

module.exports={runStudio,killTree};
