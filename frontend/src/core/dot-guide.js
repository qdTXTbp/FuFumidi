// Bounded local intents. Never turn text from a model into an action, route or URL.
import { guideIntent } from './guide_navigation.js';

const guidedTopics = {
  import:'library.import', edit:'playedit.roll', transcribe:'create.queue', render:'create.render',
  omr:'create.score-input', score:'library.score', format:'create.format', arrange:'playedit.arrange',
  singer:'playedit.singer', cover:'playedit.cover', rhythm:'rhythm.keys', fonts:'resources.instruments',
  models:'resources.models', gpu:'create.engines', storage:'resources.space', ai:'start.dot', guide:'start.help'
};
export function dotGuideStep(topic,query){
  return guideIntent(query) || (Object.hasOwn(guidedTopics,topic) ? guidedTopics[topic] : null);
}
export const TOPICS = Object.freeze({
  import: {title:"导入 MIDI",
    hint:"选择一个或多个 MIDI 文件，确认要加入的歌单。在音乐页点曲名播放，打开工作台继续编辑。",
    terms:["导入","添加曲子","打开曲子","导入midi","导入文件","import","add a song","読み込み","取り込む","インポート"], related:["music","edit"]},
  edit: {title:"编辑音符",
    hint:"打开「工作台 → 编辑」，点「工程」新建工程或添加轨道。在钢琴卷帘画音符，点顶栏保存。",
    terms:["编辑","新建","空白","从零","画音符","钢琴卷帘","edit","blank","project","piano roll","ノート","編集","プロジェクト"], related:["arrange","score"]},
  transcribe: {title:"音频转 MIDI",
    hint:"在转录页添加一段音频。先用片段试听核对主旋律和漏音，调整识别引擎和阈值，再处理整曲。",
    terms:["转完了找不到","转完找不到","校对","校對","轉完了找不到","校正","review notes","音频转","mp3转midi","歌曲转midi","转录","提取旋律","识别音频","人声转","transcrib","audio to midi","pitch detection","採譜","音声から","音声認識"], related:["models","gpu"]},
  render: {title:"渲染音频",
    hint:"选择 MIDI、音色库和输出目录。先渲染一小段确认乐器、音量和响度，再导出完整音频。",
    terms:["导出视频","導出影片","輸出影片","動画を書き出","export video","渲染","导出音频","midi转","转mp3","转wav","render","midi to audio","midi to mp3","レンダリング","オーディオ書き出し"], related:["fonts","format"]},
  omr: {title:"识别乐谱",
    hint:"把扫描图或 PDF 放到识谱页，检查页面顺序和谱表。已有 MusicXML 或 MXL 时可以直接导入，避免再次识别。",
    terms:["识谱","拍照","扫描","图片转","五线谱转","读谱","omr","pdf to","recognize","楽譜認識","画像から"], related:["score","models"]},
  score: {title:"乐谱与 PDF",
    hint:"在音乐页打开乐谱，选择总谱、单轨或左右手分谱。导出长谱时先看分页预览，再选择 PDF 或分页图片。",
    terms:["乐谱","pdf","打印","五线谱","总谱","分谱","导出","musicxml","mxl","score","export","print","楽譜","印刷","書き出し"], related:["omr","render"]},
  format: {title:"格式转换",
    hint:"在创作页选择格式转换，添加文件并指定目标格式。先查看可用编码器，确认保存目录和重名处理方式。",
    terms:["格式转换","转码","转换格式","视频转换","批量转换","mp4","转格式","压缩","format","convert","transcode","形式変換","変換"], related:["render","omr"]},
  arrange: {title:"多轨编排",
    hint:"在「工作台 → 编辑」切到「编排」，把旋律和伴奏对齐。双击可编辑的 MIDI 片段，回到钢琴卷帘修改音符。",
    terms:["编排","编曲","伴奏","混音","节奏","切片","arrange","mix","編曲","ミックス"], related:["edit","singer"]},
  singer: {title:"歌声调教",
    hint:"用音符和歌词合成歌声。添加歌声轨并选择声库，按乐句对齐歌词，先试听一句再调整音高曲线。",
    terms:["制库","製庫","声库制作","聲庫製作","音源制作","train a voicebank","调教","歌声","人声轨","歌词","utau","diffsinger","svs","vocal synthesis","歌声","調声"], related:["cover","models"]},
  cover: {title:"翻唱工作流",
    hint:"导入有权使用的人声或混音，必要时先分离人声。选择已授权的音色，短句试听后再与伴奏混合。",
    terms:["翻唱","换声","变声","分离人声","rvc","svc","cover","voice conversion","声質変換","歌声変換"], related:["singer","models"]},
  rhythm: {title:"音游练习",
    hint:"选一首曲子，从六键练习开始。先校准延迟，再调整流速。谱面主题决定音符和判定样式，舞台背景可以单独选择。",
    terms:["音游","铺面","谱面","舞台","延迟","按键","判定","6k","六键","节奏游戏","rhythm","game","リズム","譜面","判定"], related:["fonts","guide"]},
  fonts: {title:"音色工坊",
    hint:"在音色工坊安装或导入 SF2，然后选择音色并试听。音游里也要确认当前音源，缺少音色时可用内置声音。",
    terms:["音色","soundfont","sf2","音源","没有声音","无声","no sound","sound bank","サウンドフォント"], related:["render","rhythm"]},
  models: {title:"模型管理",
    hint:"先选引擎，再检查运行时与权重是否齐全。遇到依赖错误时先修复对应运行时，避免重复下载模型。",
    terms:["模型","依赖","插件","下载","引擎","运行时","model","dependencies","download","engine","モデル","依存"], related:["gpu","storage"]},
  gpu: {title:"GPU 与性能",
    hint:"先检查设备与增强包是否匹配。显存不足时降低性能档位、关闭并发，或选 CPU 处理短片段再比较。",
    terms:["显卡","性能","卡顿","显存","崩溃","缓慢","低配","cuda","gpu","amd","nvidia","directml","oom","vram","graphics","メモリ","遅い"], related:["models","storage"]},
  storage: {title:"存储治理",
    hint:"先看各分类占用，再预览清理范围。清缓存后部分资源需要重建。曲库、工程草稿和模型先备份，确认提示后再操作。",
    terms:["缓存","清理","存储","空间","磁盘","删除","cache","disk","storage","clean","キャッシュ","削除","容量"], related:["models","guide"]},
  generate: {title:"AI 创作助手",
    hint:"在创作助手里填入风格、速度和配器。也可选择已授权的音频进行转录。先核对发送内容和服务地址再运行。",
    terms:["生成midi","ai生成","写歌","创作助手","生成音乐","ai作曲","compose","generate","作曲","自動作成"], related:["ai","transcribe","ace"]},
  ace: {title:"ACE 本机作曲",
    hint:"在「创作 → 作曲」填写风格与歌词，可用自动时长，先写乐谱可先看 ABC。启动 ACE 服务后模型会常驻显存，生成完成自动加入音频曲库。",
    terms:["ace","acemusic","本机作曲","本机生成","整曲生成","一句话写歌","自动时长","先写乐谱","ace music","local compose","ace作曲","ローカル作曲"], related:["generate","models","gpu"]},
  ai: {title:"AI 接入",
    hint:"在设置里开启 AI，选择兼容对话接口并保存地址和模型。专用 MIDI 接口与自备命令可以在创作助手中使用。",
    terms:["ai接入","api","密钥","接入","配置ai","ai设置","ai","provider","接口","設定","対話"], related:["generate","guide"]},
  guide: {title:"学习课程",
    hint:"打开交互引导，选择想学的任务。建议先从导入与播放开始，再尝试编辑、转录和导出。",
    terms:["引导","学习","课程","新手","教程","帮助","怎么用","入门","guide","help","tutorial","使い方","ガイド"], related:["import","transcribe"]},
});

const clean=value=>String(value||'').normalize('NFKC').toLowerCase().replace(/\s+/g,'');
const entries=Object.entries(TOPICS).map(([id,topic])=>[id,topic.terms.map(clean)]);
export function dotSearch(query) {
  const raw=String(query||'').slice(0,1600).toLowerCase();
  const text=clean(raw);
  const found=[];
  if (!text) return [];
  for (const [id,terms] of entries) {
    let best=0, hits=0;
    for (const term of terms) {
      if (!text.includes(term)) continue;
      if (['ai','api','amd','svc','rvc','oom','omr','gpu'].includes(term) &&
          !new RegExp('(^|[^a-z])'+term+'([^a-z]|$)').test(raw)) continue;
      hits++;
      const specificity=Math.min(16,term.length)+(/[\u3040-\u9fff]/.test(term)?3:0);
      best=Math.max(best,specificity+(text===term?24:0));
    }
    if(hits)found.push({id,score:best+Math.min(4,hits-1)});
  }
  return found.sort((a,b)=>b.score-a.score).map(row=>row.id).slice(0,3);
}
export function dotSuggestions(view,tab,hasMidi,hasAudio) {
  const general=hasMidi?['edit','score','render','rhythm']:hasAudio?['transcribe','cover','format','guide']:['import','transcribe','edit','rhythm'];
  const group={
    music:hasAudio?['transcribe','cover','fonts','format']:['import','score','fonts','edit'],
    views:['edit','arrange','singer','cover'],
    transcode:['transcribe','render','omr','format','ace'],
    rhythm:['rhythm','fonts','import','gpu'],
    resources:['models','fonts','storage','gpu'],
  };
  const selected=view==='transcode'?({convert:'render',score:'omr'})[tab]||tab:
    view==='resources'?({model:'models',soundfonts:'fonts'})[tab]||tab:tab;
  const list=Object.hasOwn(group,view)?group[view]:general;
  return list.includes(selected)?[selected,...list.filter(id=>id!==selected)]:list;
}

const routes=Object.freeze({
  omr:['transcode','score'],format:['transcode','format'],fonts:['resources','soundfonts'],
  storage:['resources','storage'],models:['resources','model'],render:['transcode','convert'],
  transcribe:['transcode','transcribe'],rhythm:['rhythm',''],edit:['views','edit'],arrange:['views','arrange'],
  cover:['views','cover'],singer:['views','singer'],score:['music','score'],music:['music','play'],
  ace:['transcode','compose'],
});
export function dotAction(id,app,tasks) {
  if (id==='ai'||id==='gpu') {
    app.ui.settingsTab=id;app.ui.settingsOpen=true;
  } else if (id==='guide') app.ui.guideOpen=true;
  else if (id==='generate') {tasks.openAssistant=true;app.setView('transcribe');}
  else if (Object.hasOwn(routes,id)) {
    const [view,tab]=routes[id];
    app.setView(view);
    if(tab)app.syncHash(tab);
  } else return false;
  return true;
}
export function dotError(code) {
  switch(code) {
    case 'http-401': case 'http-403': case 'key-address': case 'key-storage': return '请在设置中核对服务地址和凭据。';
    case 'http-429': case 'http-503': case 'busy': return '服务繁忙，请稍后再试。';
    case 'confirm': case 'bad-kind': case 'disabled': return '接入配置已变化，请重新确认。';
    case 'no-key': case 'endpoint': return '请先配置对话兼容接口和模型。';
    case 'cancelled': return '已取消';
    case 'timeout': return '请求超时，请稍后重试。';
    case 'bad-result': case 'oversize':return '回复为空或超出限制，请缩小问题范围。';
    default:return '服务连接失败，可切换至离线帮助。';
  }
}
