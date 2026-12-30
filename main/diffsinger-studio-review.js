'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const {check, localPath} = require('./diffsinger-studio-paths');

const statuses = ['accepted', 'review', 'rejected', 'reserved'];
const stamp = st => [st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].join(':');

// A review request names a previous job, never a file. Bind the capability
// to that exact report before sending the completed job to the renderer.
async function allowReport(workspace,report) {
  const file=localPath(report);
  check(path.dirname(file)===path.join(workspace,'reports') &&
    /^\d{8}-\d{6}-[0-9a-f]{10}\.json$/.test(path.basename(file)), 'UNSAFE_REPORT');
  const st=await fs.lstat(file,{bigint:true});
  check(st.isFile() && st.nlink===1n && path.relative(file,await fs.realpath(file))==='', 'UNSAFE_REPORT');
  check(st.size>0 && st.size<=16*1024**2, 'REPORT_LIMIT');
  return {file,stamp:stamp(st),size:Number(st.size)};
}

function reviewRow(row) {
  check(row && statuses.includes(row.status),'BAD_REPORT');
  const text=(s,n=256)=>typeof s==='string'?s.slice(0,n):'';
  const reason=text(row.reason,100);
  const item={name:text(row.name),source:text(row.source),status:row.status,
    reason,reasons:reason?[reason]:[],language:text(row.language,32),material:text(row.material,32)};
  if(row.split==='train'||row.split==='valid')item.split=row.split;
  for (const key of ['seconds','sampleRate','channels','peak','rmsDB','f0Min','f0Max','clipped']) {
    if(Number.isFinite(row[key]))item[key]=row[key];
  }
  return item;
}

async function reviewPage(task,{filter='all',offset=0}) {
  check((filter==='all'||statuses.includes(filter)) && Number.isSafeInteger(offset) &&
    offset>=0 && offset<=50000,'BAD_REVIEW');
  check(task.report,task.reportError || 'NO_REPORT');
  const {file,stamp:expected,size}=task.report;
  const fd=await fs.open(file,'r');
  try {
    check(stamp(await fd.stat({bigint:true}))===expected,'REPORT_CHANGED');
    const bytes=Buffer.alloc(size);
    let read=0;
    while(read<size) {
      const {bytesRead}=await fd.read(bytes,read,size-read,read);
      check(bytesRead>0,'REPORT_CHANGED');
      read+=bytesRead;
    }
    check(stamp(await fd.stat({bigint:true}))===expected,'REPORT_CHANGED');
    const data=JSON.parse(bytes.toString('utf8'));
    check(data.action===task.action && Array.isArray(data.items),'BAD_REPORT');
    check(data.items.length<=50000,'REPORT_LIMIT');
    const items=[];
    let total=0;
    for(const row of data.items) {
      if(filter!=='all' && filter!==row?.status)continue;
      if(total++>=offset && items.length<50)items.push(reviewRow(row));
    }
    return {ok:true,total,items};
  } finally { await fd.close(); }
}

module.exports={allowReport,reviewPage};
