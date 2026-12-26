export const AUDIO_TYPES=['wav','flac','mp3','aac','m4a','ogg','opus'];
export const VIDEO_TYPES=['mp4','mov','mkv','webm','avi'];
export const ARCHIVE_TYPES=['zip','7z'];
export const SCENE_TYPES=['mp4','webm','jpg','webp','png'];
export const EXT_LABELS={test:'校验压缩包',unpack:'解压到新文件夹',images:'提取内嵌图片',txt:'提取文本'};
export const TYPE_LABELS={audio:'音频',video:'视频',midi:'MIDI',image:'图片',pdf:'PDF',office:'办公文档',subtitle:'字幕',archive:'压缩包',volume:'分卷压缩包'};
export const STATUS_LABELS={scanning:'正在识别',ready:'待处理',queued:'等待中',error:'失败',running:'处理中',done:'已完成',skipped:'已跳过',canceled:'已取消',used:'已合并'};
export const STATUS_ICONS={audio:'audioFile',video:'video',subtitle:'lyrics',image:'wallpaper',midi:'music',office:'list',pdf:'score',archive:'box',volume:'layers'};
export const MESSAGES={
  missingRuntime:'当前运行时缺少转换组件，请安装完整包',worker:'本地转换引擎没有响应',permission:'没有文件读写权限',
  missing:'找不到文件，请重新选择',changed:'源文件已改变，请重新添加',expired:'文件选择已失效，请重新添加',
  invalidFile:'文件已损坏或无法读取',noMedia:'没有识别到可用的音轨或视频流',unsupported:'当前文件或目标格式不受支持',
  invalid:'请检查输出设置',space:'可用空间不足，请更换输出目录',busy:'已有任务正在运行',canceled:'已取消',failed:'处理失败',
  tooMany:'文件或分段数量超出限制',tooLarge:'文件过大，超过处理上限',pixelLimit:'图片像素过多，请降低分辨率',
  pageLimit:'页数过多，请分段处理',range:'请检查时间、页码或尺寸范围',pdfLocked:'请先解除 PDF 密码保护',pdfInvalid:'PDF 页结构无效',
  noText:'没有文本层，扫描谱页可转图片后识谱',noImages:'这些页面没有内嵌图片',caj:'暂时只支持内容为 PDF 的 CAJ 文件',
  officeInvalid:'文档结构无效或缺少正文',officeEmpty:'没有可打印的文字或图片',macros:'为安全起见，不处理含宏文件',
  externalIgnored:'已忽略外部链接和远程图片',imageIgnored:'部分嵌入对象无法转换',officeLayout:'保留文字、基础表格和常用图片，复杂版式及分页可能变化',
  pdfStatic:'已保留页面内容，未复制表单和交互批注',firstFrame:'多帧图片只转换首帧',volumeOrder:'请按同一组选择全部分卷，从 001 开始且不能缺卷',
  archivePath:'压缩包包含不安全或冲突的路径',unpackLimit:'解压总量上限为 2 GiB，最多 4096 项',emptyArchive:'压缩包中没有文件',
  encrypted:'不支持加密压缩包',encode:'编码失败，请检查容器、编码和音轨是否兼容',verify:'结果未通过完整性校验',duration:'导出时长与预期不符',
  sizeTarget:'请检查目标体积与视频时长',sizeEstimate:'输出与目标体积相差超过 20%',cpuRetry:'硬件编码不可用，已用 CPU 完成',
  subtitle:'请选择兼容的字幕文件或字幕轨',multiple:'本操作需要按顺序选中多个输入',incompatible:'选中的文件或轨道不兼容',
  copyRange:'直接封装不支持裁切',joinRange:'拼接前请先完成单个文件的裁切',gifRange:'请把 GIF 截取范围设在 90 秒内',
  timeout:'处理超时，请缩小选段后重试',ffmpegMissing:'缺少内置媒体引擎',exists:'目标文件已存在',forbidden:'当前窗口没有访问权',
};
export const PRESETS={
  small:{quality:72,bitrate:96,depth:16,crf:30,dpi:120,level:6,lossless:false},
  normal:{quality:88,bitrate:192,depth:16,crf:22,dpi:180,level:5,lossless:false},
  high:{quality:96,bitrate:320,depth:24,crf:17,dpi:300,level:4,lossless:true}
};
export const GROUPS={
  join:'按队列顺序拼接',mux:'用第二个文件替换音轨',subtitle:'封装外部字幕',merge:'合并为一个 PDF',pack:'打包为一个压缩包',volumes:'重组分卷'
};
export function fileSize(size) {
  if(!Number.isFinite(size))return '—';
  const i=Math.min(4, Math.floor(Math.log(Math.max(1,size))/Math.log(1024)));
  return (size/1024**i).toFixed(i===0?0:1)+' '+['B','KiB','MiB','GiB','TiB'][i];
}
export function seconds(value) {
  const v=Math.max(0,Number(value)||0), m=Math.floor(v/60);
  return [m>=60?Math.floor(m/60):null,String(m%60).padStart(2,'0'),String(Math.floor(v%60)).padStart(2,'0')].filter(x=>x!==null).join(':');
}
export function initialParams() {
  return {...PRESETS.normal,preset:'normal',start:0,end:0,split:0,rate:0,channels:0,rotate:0,width:0,height:0,
    fps:0,denoise:false,loudness:0,metadata:true,mute:false,targetMB:0,hardware:'cpu',audioTrack:0,subtitleTrack:-1,
    videoTrack:0,pages:'',volumeMB:0,background:'white',margin:8,splitPages:false,copy:false,cropEnabled:false,
    crop:[0,0,0,0]};
}
export function defaultFormats(info={}) {
  const choices={audio:'wav',video:'mp4',image:'png',office:'pdf',pdf:'png',archive:'unpack',volume:'unpack',midi:'zip',subtitle:'zip'};
  const preferred=choices[info.kind];
  return [info.formats?.includes(preferred)?preferred:info.formats?.[0] || 'zip'];
}
export function groupOptions(items) {
  if(items.length<2)return {};
  const info=items.map(f=>f.info||{}), first=info[0], opts={};
  const all=kind=>info.every(i=>i.kind===kind);
  if (all('volume')) opts.volumes=['unpack','test'];
  if (all('pdf')||all('image'))opts.merge=['pdf'];
  if (info.length<=32 && (all('video')||all('audio'))) {
    opts.join=first.formats.filter(f=>VIDEO_TYPES.includes(f)||AUDIO_TYPES.includes(f)&&info.every(i=>i.audio?.length));
  }
  if (info.length===2 && first.kind==='video') {
    const types=first.formats.filter(f=>['mp4','mov','mkv','webm'].includes(f));
    if (info[1].kind==='audio') opts.mux=types;
    if (info[1].kind==='subtitle') opts.subtitle=types;
  }
  opts.pack=ARCHIVE_TYPES;
  return opts;
}
export function paramsFor(item,format,group='') {
  const p=JSON.parse(JSON.stringify(item.params));
  const video=VIDEO_TYPES.includes(format);
  p.operation=['join','mux','subtitle'].includes(group)?group:video&&p.copy?'copy':'convert';
  delete p.copy;
  if(!p.cropEnabled)delete p.crop;
  if (p.operation==='join'||p.operation==='copy') {
    p.start=p.end=p.split=0;
  }
  if (p.operation==='copy') {
    p.hardware='cpu';
    p.targetMB=0;
  }
  if(group==='merge')p.splitPages=false;
  if(group==='subtitle'||group==='join')p.subtitleTrack=-1;
  if(group==='mux')p.mute=false;
  if(!video) {p.targetMB=0;p.mute=false;p.hardware='cpu';}
  return p;
}
export function availableTargets(item) {
  return [...new Set([...(item?.info?.formats||[]),...ARCHIVE_TYPES])];
}
export function transferTypes(file) {
  const ext=file?.name?.split('.').pop().toLowerCase();
  const result=[];
  if(file?.folder)return [];
  if(AUDIO_TYPES.includes(ext))result.push('transcribe','workbench');
  if(['pdf','jpg','png','bmp','webp'].includes(ext))result.push('score');
  if(SCENE_TYPES.includes(ext)&&file.size<=256*1024*1024)result.push('rhythm');
  if(['mid','midi'].includes(ext))result.push('workbench');
  return result;
}
export function validateQueue(row, group='', count=1) {
  const p=row.params;
  if(group && count<2)return 'multiple';
  if(!row.formats?.length)return 'unsupported';
  const timed=['audio','video'].includes(row.info?.kind) && !['join','pack'].includes(group);
  if(timed && (!p.copy||row.formats.some(f=>AUDIO_TYPES.includes(f)||f==='gif'))) {
    if (p.start<0 || p.end<0 || (p.end>0&&p.end<=p.start) || p.split<0 || (p.split>0&&p.split<.2) ||
      (row.info.duration>0 && (p.start>=row.info.duration || p.end>row.info.duration+.08)))return 'range';
    if (row.formats.includes('gif') && (p.end||row.info.duration)-p.start>90&&!p.split)return 'gifRange';
  }
  return '';
}
