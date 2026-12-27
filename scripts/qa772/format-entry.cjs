'use strict';
require('../../main/stdio').guardOutputPipes();
// Test entry only. The production main process does not special-case a directory grant.
const {dialog, app}=require('electron');
const path=require('node:path');
const fs=require('node:fs');
const root=path.resolve(__dirname,'../..');
const dir=process.env.FUFUMIDI_E2E_DATA_ROOT;
if(process.env.FUFUMIDI_E2E!=='1'||app.isPackaged || !dir || !path.resolve(dir).startsWith(path.join(root,'scripts','e2e','artifacts','data-')))throw Error('Isolated fixtures only');
const output=path.join(dir,'qa-outputs');
fs.mkdirSync(output,{recursive:true});
function fatal(err){
  try{fs.appendFileSync(path.join(dir,'failure.log'),String(err?.stack||err)+'\n');}
  finally{app.exit(1);}
}
process.on('uncaughtException',fatal);
process.on('unhandledRejection',fatal);
dialog.showOpenDialog=async(_win,opts)=>opts?.properties?.includes('openDirectory')
  ? {filePaths:[output],canceled:false} : process.env.FUFUMIDI_QA_PDF ? {filePaths:[process.env.FUFUMIDI_QA_PDF],canceled:false} : {filePaths:[],canceled:true};
dialog.showSaveDialog=async(...args)=>{
  const opts=args.at(-1)||{};
  const name=path.basename(opts.defaultPath||'qa-output.bin');
  if(!name||name==='.'||name==='..')return {canceled:true};
  return {filePath:path.join(output,name),canceled:false};
};
dialog.showErrorBox=(title,message)=>fatal(Error(title+' '+message));
app.setAppPath(root);
require('../../main.js');
