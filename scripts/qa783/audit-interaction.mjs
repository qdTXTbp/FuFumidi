#!/usr/bin/env node
// Static possibilities are not execution results. Evidence belongs to one
// template control + gesture, never to every row in a file or a v-for.
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(new URL('../../frontend/package.json', import.meta.url));
const { parse, babelParse } = require('vue/compiler-sfc');
const postcss = require('postcss');
const slash = p => p.replaceAll('\\','/');
const uniq = items => [...new Set(items.filter(Boolean))];
const list = items => uniq(items).join('、');
const absolute = /(?:[a-z]:[\\/]|\\\\[^\\]|\/(?:mnt|Users|home|Volumes|tmp|private|var|opt)\/|file:\/\/|AppData[\\/])/i;
const clean = (s,limit=180) => {
  const text = String(s ?? '').replace(/[\s\u0000-\u001f]+/g,' ').trim();
  if (absolute.test(text)) return '（省略本机路径）';
  return text.length > limit ? text.slice(0,limit-1)+'…' : text;
};
const nativeTags = new Set(['button','textarea','select','summary','input']);
const pointerEvents = /^(?:click|dblclick|auxclick|contextmenu|mouse\w+|pointer\w+|lostpointercapture|gotpointercapture|touch\w+|wheel|gesture\w+|key\w+|drag\w*|drop|input|change|submit|reset|focus\w*|blur|scroll\w*|paste|copy|cut|beforeinput|selectstart|select|composition\w+|tap|longpress)$/i;
const cursorAction = /^(pointer|grab(?:bing)?|move|crosshair|zoom-in|zoom-out|[\w-]+-resize)$/;
const pageNames = [
  [/ScoreConvert|SheetReader|Recognition/i,'识谱'], [/Convert|Render|Export|Video/i,'渲染与导出'],
  [/Transcrib|Transcode|Transcri|OmniModel/i,'转录'], [/Format/i,'格式转换'],
  [/SideBar|Playlist|Library(?!Theme)|Listening|Audio|PlayerBar|Play(?:er)?\.vue/i,'曲库与播放'],
  [/Edit|Arrange|Studio|PianoRoll|Tracks|Timeline|Automation/i,'编辑与编排'],
  [/Sing|Vocal|Voice|DiffSinger/i,'调教'], [/Cover|Dialogue/i,'翻唱与台词'],
  [/Score|Sheet/i,'乐谱'], [/Viz|Waterfall|Stage|RollPreview/i,'可视化'],
  [/Task|Job/i,'任务'], [/Resource|Model/i,'资源'], [/Settings|Prefs|Options/i,'设置'],
];
function page(file) {
  if (/Rhythm|\/game\//i.test(file)) return '音游';
  if (/Appearance|Theme|Wallpaper/i.test(file)) return '外观与主题';
  return pageNames.find(([pattern]) => pattern.test(file))?.[1] || file.split('/').at(-1).replace(/\.vue$/,'');
}
const atom = (p,name) => p.type===6 && p.name===name ||
  p.type===7 && p.name==='bind' && p.arg?.content===name;
const val = a => (a?.type===6 ? a.value?.content : a?.exp?.content) || '';
const prop = (n,name) => n.props?.find(p=>atom(p,name));
const attr = (n,name) => val(prop(n,name));
const mod = a => (a.modifiers||[]).map(v=>typeof v==='string'?v:v.content);
function directText(n) {
  const t=[];
  function visit(node) {
    if (t.length>=6 || (node!==n&&nativeTags.has(node.tag))) return;
    if (node.type===2) t.push(node.content);
    if (node.type===5) t.push(node.content.content);
    if (node.tag==='Icon' && !t.length) t.push(attr(node,'name'));
    if (node.type===1 && !['canvas','svg'].includes(node.tag)) for (const c of node.children) visit(c);
  }
  visit(n);
  return clean(t.join(' '),70);
}

// Match a rightmost selector hint (never an assertion of computed CSS).
function styles(css,origin,line=1) {
  const index = new Map();
  postcss.parse(css,{from:undefined}).walkRules(rule=>{
    const cursor=rule.nodes.find(v=>v.prop==='cursor' && cursorAction.test(v.value));
    for (const selector of rule.selectors) {
      const focus=/:(focus|focus-visible|focus-within)\b/.test(selector);
      const phases=['hover','active','disabled'].filter(s=>selector.includes(':'+s));
      if (!cursor && !focus && !phases.length) continue;
      const fragment=selector.replace(/:[\w-]+\([^()]*\)/g,'');
      const tail=fragment.split(/[\s>+~]+/).at(-1);
      if (!tail) continue;
      // e.g. ".toolbar > span" must not give every span in the application a pointer.
      const token=tail.match(/[.#][\w-]+/)?.[0] ||
        (tail===fragment && tail.match(/^(?:button|input|textarea|summary|select|a|label)(?=:|$)/)?.[0]);
      if (!token) continue;
      if (!index.has(token)) index.set(token,[]);
      index.get(token).push({cursor:cursor?.value,focus,phases,origin:origin+':'+(rule.source.start.line+line-1)});
    }
  });
  return index;
}
function scriptHints(d) {
  const listeners=new Map(), gestures=new Map(), methods=new Map();
  for (const block of [d.script,d.scriptSetup].filter(Boolean)) {
    const ast=babelParse(block.content,{sourceType:'module',plugins:['typescript','jsx','decorators-legacy']});
    const loc=n=>n.loc.start.line+block.loc.start.line-1;
    const raw=n=>n?block.content.slice(n.start,n.end):'';
    function visit(n) {
      if (!n?.type) return;
      if (n.type==='VariableDeclarator' && n.init?.callee?.name==='pointerDrag') {
        const names = n.init.arguments?.[0]?.properties?.map(p=>p.key?.name) || [];
        gestures.set(n.id.name,{loc:loc(n),names});
      }
      if (n.type==='FunctionDeclaration' && n.id?.name) methods.set(n.id.name,loc(n));
      if (n.type==='VariableDeclarator' && /FunctionExpression$/.test(n.init?.type)) methods.set(n.id.name,loc(n));
      if (/^(Optional)?CallExpression$/.test(n.type) && n.callee?.property?.name==='addEventListener') {
        const type=n.arguments[0]?.value;
        const ref=raw(n.callee.object).replace(/\??\.value$/,'');
        if (type && pointerEvents.test(type) && !['document','window'].includes(ref)) {
          if (!listeners.has(ref)) listeners.set(ref,[]);
          listeners.get(ref).push({type,fn:raw(n.arguments[1]),line:loc(n),mods:[],script:true});
        }
      }
      for(const child of Object.values(n)) {
        if (Array.isArray(child)) for(const item of child) visit(item);
        else if (child?.type) visit(child);
      }
    }
    visit(ast.program);
  }
  return {listeners,gestures,methods};
}
function inspect(n,file,parent,context) {
  const {listeners,gestures,methods,css}=context;
  const {line,column}=n.loc.start;
  const tag=n.tag, role=attr(n,'role'), inputType=tag==='input'?attr(n,'type')||'text':'';
  const has=k=>!!prop(n,k);
  const literal = name => val(n.props.find(p=>p.type===6&&p.name===name));
  const markers=n.props.filter(p=>/^data-/.test(p.type===6?p.name:p.name==='bind'?p.arg?.content||'':''))
    .map(p=>(p.type===6?p.name:p.arg.content)+(val(p)?'='+clean(val(p),50):''));
  const id=literal('id'), classes=literal('class').split(/\s+/).filter(Boolean);
  const tokens=[tag,id&&'#'+id,...classes.map(c=>'.'+c)].filter(Boolean);
  const hints=css.flatMap(index=>tokens.flatMap(key=>index.get(key)||[]));
  const inline=attr(n,'style').match(/cursor:\s*['"]?([\w-]+)/)?.[1];
  const cursors=uniq([cursorAction.test(inline)?inline:'',...hints.map(h=>h.cursor)]);
  const direct = n.props.filter(p=>p.type===7&&p.name==='on'&&(
    !p.arg||!p.arg.isStatic||n.tagType===1||pointerEvents.test(p.arg.content))).map(p=>({
    type:p.arg?.content||'*',fn:val(p),line:p.loc.start.line,mods:mod(p)
  }));
  const events=[...direct,...(listeners.get(attr(n,'ref'))||[])];
  const model=n.props.filter(p=>p.type===7&&p.name==='model').map(val);
  const acts=n.props.filter(p=>p.type===7&&/drag|scroll|resize|gesture|longpress|click|tap|wheel|shortcut|hotkey/.test(p.name));
  const native=nativeTags.has(tag) || tag==='a'&&has('href') || ['video','audio'].includes(tag)&&has('controls') ||
    has('contenteditable')&&attr(n,'contenteditable')!=='false';
  const focusable=has('tabindex')&&attr(n,'tabindex')!=='-1';
  const proxy=tag==='label'&&(has('for')||n.children.some(c=>nativeTags.has(c.tag)));
  const draggable=has('draggable')&&attr(n,'draggable')!=='false';
  const custom=n.tagType===1;
  const surface=['canvas','iframe'].includes(tag);
  const interactive=/^(button|link|checkbox|radio|switch|slider|option|tab|menuitem\w*|treeitem|gridcell|spinbutton|scrollbar|separator|combobox)$/.test(role);
  const pattern=/\b(handle|grip|resizer|splitter|draggable|drag|seek|hitbox|hitarea|knob|dropzone|btn|scrub|hotspot|clickable)\b/i;
  const visual=!!cursors.length||pattern.test(classes.join(' '));
  const inferredOnly=!native&&!proxy&&!draggable&&!surface&&!focusable&&!interactive&&!acts.length&&!model.length&&!events.length;
  if (inferredOnly && (!visual||parent.control||literal('aria-hidden')==='true')) return;
  // Keep label-only proxies for visually hidden fields. A visible target gets the
  // accessible label instead of inflating the inventory with a duplicate entry.
  if (proxy && !events.length && !focusable && !interactive && !draggable && !acts.length &&
      (context.visibleIds.has(literal('for')) || n.children.some(c=>nativeTags.has(c.tag)&&visible(c)))) return;
  const bound=events.filter(e=>e.fn);
  const key=events.filter(e=>/^key/.test(e.type)&&e.fn);
  const declarative=events.map(e=>e.type).join(' ');
  const guard=events.length>0&&!bound.length && !native&&!surface&&!role&&!model.length;
  if (guard&&!visual&&!focusable&&!acts.length&&!draggable) return;
  const modal=bound.some(e=>e.type==='click'&&e.mods.includes('self'));
  const gesturesUsed=bound.map(e=>gestures.get(e.fn.match(/^(\w+)\.down$/)?.[1])).filter(Boolean);
  const dnd=draggable||bound.some(e=>/^(?:dragstart|dragend|drop)$/.test(e.type));
  const down=bound.some(e=>/^(?:pointerdown|mousedown|touchstart)$/.test(e.type));
  const motion=bound.some(e=>/^(?:pointermove|mousemove|touchmove)$/.test(e.type));
  const drag=dnd||gesturesUsed.length>0||down&&(motion||role==='slider'||role==='separator'||
    /drag|scrub|seek|resize|slide|move|grip|reorder/i.test([...classes,...bound.map(e=>e.fn)].join(' '))||
    cursors.some(c=>/grab|move|resize/.test(c)));
  const cue=list([...cursors.map(c=>'cursor='+c),...hints.flatMap(h=>h.phases),has('aria-pressed')&&'按下',has('aria-selected')&&'选中',has('aria-expanded')&&'展开']);
  const action=list([native&&(tag==='button'?'激活':tag==='a'?'打开':tag==='summary'?'展开':'输入或选择'),proxy&&'转交表单字段',
    model.length&&'双向绑定',draggable&&'拖放',surface&&'绘制区，核查命中',...events.map(e=>e.type),...acts.map(a=>'v-'+a.name)]);
  const label=attr(n,'aria-label')||attr(n,'title')||attr(n,'placeholder')||attr(n,'aria-labelledby')||
    context.labels.get(id)||parent.label||directText(n)||markers[0]||id||classes.join('.')||tag;
  const accessibility=key.map(e=>[e.type,...e.mods].join('.')+' → '+clean(e.fn,66));
  const shortcut=attr(n,'aria-keyshortcuts');
  const keyboard=list([native&&(tag==='button'?'原生 Enter / Space':tag==='a'?'原生 Enter':'原生键盘行为'),
    proxy&&'关联字段',shortcut,...accessibility])||'需核查替代入口';
  const declaredUndo=events.filter(e=>/cancel|lostpointercapture|blur|dragend/.test(e.type)||e.mods.includes('esc')||
    /\b(undo\w*|redo\w*|restore\w*|cancel\w*|reset\w*)\b/i.test(e.fn));
  const cancellation=list([...gesturesUsed.map(g=>'pointerDrag@'+g.loc+' (Escape / blur / lostpointercapture'+(g.names.includes('cancel')?' / cancel 回调':'')+')'),
    ...declaredUndo.map(e=>e.type+'@'+e.line)])||'需追踪处理函数';
  const focus=list([native?'原生焦点':focusable?'tabindex='+attr(n,'tabindex'):has('tabindex')?'程序焦点':'本节点无显式焦点',
    hints.some(h=>h.focus)&&'匹配焦点样式候选',...(n.props.filter(p=>p.type===7&&['if','show','for'].includes(p.name)).map(p=>'v-'+p.name)),
    ...['disabled','aria-disabled','readonly','inert','aria-busy','aria-hidden'].filter(has).map(k=>k+'='+clean(attr(n,k)||'true',70))]);
  const gap=[];
  if (inferredOnly&&!parent.control) gap.push('仅外观暗示可操作，核实委托或装饰');
  if (!guard&&!modal&&!parent.control&&!native&&!proxy&&!custom&&!key.length &&
    (interactive||bound.some(e=>['click','dblclick','contextmenu'].includes(e.type)))) gap.push('未见节点键盘等价操作');
  if (!native&&!custom&&key.length&&!focusable&&!has('tabindex')) gap.push('核查键盘事件的焦点来源');
  if (!guard&&drag&&!key.length&&inputType!=='range'&&!shortcut) gap.push('核查非拖动入口');
  if (!guard&&drag&&!declaredUndo.length&&!gesturesUsed.length&&inputType!=='range') gap.push('核查失焦、取消与拖后误触');
  if (events.some(e=>e.type==='drop')&&!events.some(e=>e.type==='dragover')) gap.push('核查 dragover 与无效落点反馈');
  if (surface&&!events.length) gap.push('核查画布内部命中或只读属性');
  if (tag==='button'&&!has('aria-label')&&!has('title')&&!has('aria-labelledby')&&!n.children.some(c=>c.type===2&&c.content.trim()||c.type===5))
    gap.push('核查可访问名称');
  const bindings=events.map(e=>{
    const decl=methods.get(e.fn.match(/^(\w+)(?:\(|$)/)?.[1]);
    return (e.script?'监听 ':'@')+[e.type,...e.mods].join('.')+' L'+e.line+' → '+clean(e.fn||'仅修饰符',92)+(decl?' (L'+decl+')':'');
  });
  const scope=page(file);
  const severity=guard||modal?'P2':dnd||drag&&/曲库与播放|音游/.test(scope)||
    (bound.length&&!native&&/(?:^|[- ])(?:progress-ring|turntable|seek|scrub)(?:$|[- ])/.test(classes.join(' ')))?'P0':
    drag||surface||down||inputType==='range'||/编辑与编排|调教|转录|格式转换|设置|乐谱|渲染|识谱/.test(scope)?'P1':'P2';
  const kind=guard?'事件防冒泡/默认行为':modal?'遮罩':inferredOnly?'视觉候选':surface?'画布或嵌入区':
    native?'原生':proxy?'关联标签':custom?'组件委托':parent.control?'父控件内':'自定义';
  const targets=model.map(m=>'v-model → '+clean(m,78));
  const data=list([...targets,...bound.map(e=>clean(e.fn,78)),has('href')&&'href',...acts.map(a=>val(a))]);
  const fingerprint=createHash('sha256').update(JSON.stringify([file,tag,role,n.props.map(p=>p.loc.source),label])).digest('hex').slice(0,16);
  return {
    key:file+':'+line+':'+column, fingerprint,file,line,column,scope,tag:tag+(inputType?'['+inputType+']':'')+(role?' role='+role:''),
    locator:clean([id&&'#'+id,...classes.map(x=>'.'+x),attr(n,'ref')&&'ref='+attr(n,'ref'),...markers].filter(Boolean).join(' '),180),
    kind,label:clean(label,110),expected:list([action||'仅外观线索，待核实',cue]),bindings:bindings.join(' / '),
    input:list([/\bpointer/.test(declarative)&&'Pointer Events（鼠标/触摸/笔待分测）',/\b(mouse|click|dblclick|contextmenu|drag|drop)/.test(declarative)&&'鼠标',
      /\btouch/.test(declarative)&&'触摸',/\bwheel/.test(declarative)&&'滚轮/触摸板待分测',(key.length||native)&&'键盘',native&&'原生输入']),
    data:data?'静态入口 '+clean(data,245):'待追踪，未推断结果',cancellation,keyboard,focus,
    severity,gaps:list(gap)||'未发现本规则的静态疑点',observed:'',result:'',undo:'',status:'未实测',defect:'',repair:'',proof:'',
  };
}

function visible(node) {
  return !(node.tag==='input' && attr(node,'type')==='hidden' ||
    node.props.some(p=>p.type===6&&(p.name==='hidden'||p.name==='style'&&/(?:^|;)\s*display\s*:\s*none\b/i.test(val(p)))));
}
export function inspectSource(content,file,common=[]) {
  if (absolute.test(file)||!/^frontend\/src\/[\p{L}\p{N}/ ._@-]+\.vue$/u.test(file)||file.split('/').includes('..'))
    throw Error('Expected a repository-relative Vue source');
  const {descriptor:d,errors}=parse(content,{filename:file});
  if (errors.length) throw Error(file+': '+clean(errors[0].message));
  if (d.template?.src) throw Error('External template must be scanned explicitly: '+file);
  const css=[...common,...d.styles.map(style=>styles(style.content,file,style.loc.start.line))];
  const context={...scriptHints(d),css,visibleIds:new Set(),labels:new Map()};
  function indexLabels(node) {
    if (node.type!==1 || !visible(node)) return;
    const literal=name=>val(node.props.find(p=>p.type===6&&p.name===name));
    if (node.tag==='label'&&literal('for')) context.labels.set(literal('for'),directText(node));
    if (nativeTags.has(node.tag)&&literal('id')) context.visibleIds.add(literal('id'));
    for(const child of node.children) indexLabels(child);
  }
  for(const child of d.template?.ast?.children || []) indexLabels(child);
  const rows=[];
  function visit(node,parent) {
    if (node.type!==1 || !visible(node)) return;
    const row=inspect(node,file,parent,context);
    if (row) rows.push(row);
    const control=parent.control||nativeTags.has(node.tag)||node.tag==='label'||attr(node,'role')==='button';
    const label=node.tag==='label'?directText(node):parent.label;
    for (const child of node.children) visit(child,{control,label});
  }
  for (const child of d.template?.ast?.children || []) visit(child,{control:false});
  return rows;
}
export function collect() {
  const dir=join(root,'frontend','src');
  const files=readdirSync(dir,{recursive:true,withFileTypes:true}).filter(f=>f.isFile()&&/\.(css|vue)$/.test(f.name))
    .map(f=>slash(relative(root,join(f.parentPath||f.path,f.name)))).sort();
  const common=files.filter(f=>f.endsWith('.css')).map(f=>styles(readFileSync(join(root,f),'utf8'),f));
  const vue=files.filter(f=>f.endsWith('.vue'));
  return {files:vue.length,rows:vue.flatMap(file=>inspectSource(readFileSync(join(root,file),'utf8'),file,common))};
}

const fields={
  key:'控件位置', fingerprint:'控件指纹',file:'源码路径',line:'行',column:'列',scope:'页面/功能',tag:'标签/角色',
  locator:'静态定位提示',kind:'候选类型',label:'语义/文本',expected:'视觉及动作预期（静态）',bindings:'绑定手势及行号',
  input:'声明的输入线索',data:'数据入口（未执行）',cancellation:'取消/撤销线索',keyboard:'键盘或替代线索',focus:'禁用/焦点线索',
  severity:'审查优先级',gaps:'静态疑点与复核建议',observed:'实际手势',result:'实际数据结果',undo:'取消/撤销结果',status:'实测状态（仅该手势）',defect:'实测问题严重性',repair:'修复方案及复验要求',proof:'证据',
};
const statuses=new Set(['通过','部分通过','失败','阻塞']);
export function withEvidence(rows,evidence=[]) {
  if (!Array.isArray(evidence)) throw Error('Expected an evidence array');
  const byKey=new Map(rows.map(row=>[row.key,row]));
  const seen=new Set();
  for (const e of evidence) {
    const row=byKey.get(e?.key);
    if (!row||row.fingerprint!==e.fingerprint) throw Error('Unknown or stale control');
    if (seen.has(e.key)) throw Error('Duplicate evidence');
    if (!statuses.has(e.status)) throw Error('Explicit test status required');
    // Priority is assigned by the scanner. Only observed problems may carry
    // an impact rating and remediation; do not promote a source heuristic.
    const defect=e.defect??'',repair=e.repair??'';
    if ((defect||repair) && (e.status==='通过' || !['阻断','严重','一般','轻微'].includes(defect) || !repair))
      throw Error('Invalid defect or remediation for observation');
    for(const k of ['observed','result','undo','proof',...(repair?['repair']:[])]) {
      const value=e[k];
      if (typeof value!=='string'||!value.trim()||value.length>500||absolute.test(value)||/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(value))
        throw Error('Invalid or private evidence field: '+k);
    }
    if (!/^[\p{L}\p{N}._-][\p{L}\p{N}._/@# -]*$/u.test(e.proof)) throw Error('Use a relative evidence ID');
    seen.add(e.key);
    byKey.set(e.key,{...row,observed:e.observed,result:e.result,undo:e.undo,status:e.status,defect,repair,proof:e.proof});
  }
  return [...byKey.values()];
}
export function verifyProof(base,proof) {
  const dir=realpathSync(base);
  const name=String(proof).split('#')[0];
  if(!name || isAbsolute(name) || absolute.test(name) || name.split(/[\\/]/).includes('..'))
    throw Error('Invalid evidence reference');
  let file;
  try { file=realpathSync(join(dir,name)); }
  catch { throw Error('Evidence file missing'); }
  const rel=relative(dir,file);
  if(!rel || isAbsolute(rel)||rel.split(/[\\/]/).includes('..')) throw Error('Evidence outside supplied folder');
  const meta=statSync(file);
  if(!meta.isFile() || !meta.size) throw Error('Evidence must be a non-empty file');
}
function csvCell(value) {
  const s=clean(value,4000);
  return '"'+(/^[=+@-]/.test(s)?"'":'')+s.replaceAll('"','""')+'"';
}
function md(value) {
  return clean(value,4000).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
    .replaceAll('\\','\\\\').replace(/[|\x60*_[\]]/g,ch=>'\\'+ch);
}
const tally = (rows,field) => {
  const count={};
  for(const row of rows) count[row[field]]=(count[row[field]]||0)+1;
  return count;
};
export function report(files,rows) {
  const columns=Object.keys(fields);
  const csv='\uFEFF'+[Object.values(fields).map(csvCell).join(','),...rows.map(row=>columns.map(k=>csvCell(row[k])).join(','))].join('\r\n')+'\r\n';
  const summary={files,rows:rows.length,priority:tally(rows,'severity'),evidence:tally(rows,'status'),candidateTypes:tally(rows,'kind')};
  const scopes=uniq(rows.map(r=>r.scope)).sort();
  const content=[
    '# FuFumidi 交互审查',
    '',
    '共扫描 '+files+' 份 Vue 单文件组件，记录 '+rows.length+' 个静态节点。位置从第 1 行、第 1 列起。重复渲染只记模板定义一次。',
    'P0 / P1 / P2 表示复核顺序。样式匹配、遮罩、父控件内装饰和组件委托均可能无需独立交互。画布内部、运行时生成的热点与硬件输入需实机复查。',
    '通过仅限证据列所列操作。空白实测栏表示未观察，静态线索无法证明效果或缺陷。完整字段、指纹与精确行列见同名 CSV。','',
    '| 功能 | 节点 | P0 | P1 | P2 | 通过 | 部分通过 | 失败 | 阻塞 | 未实测 |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];
  for(const scope of [...scopes,null]) {
    const part=scope?rows.filter(r=>r.scope===scope):rows;
    const counts={...tally(part,'severity'),...tally(part,'status')};
    content.push('| '+[md(scope||'合计'),part.length,...['P0','P1','P2','通过','部分通过','失败','阻塞','未实测'].map(k=>counts[k]||0)].join(' | ')+' |');
  }
  for(const scope of scopes) {
    content.push('','## '+md(scope),'',
      '| 位置 | 控件 | 预期与输入 | 事件与数据入口 | 取消、键盘与焦点 | 优先级与待核查项 | 实测手势、结果、撤销与证据 | 严重性与修复方案 |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |');
    for(const r of rows.filter(r=>r.scope===scope)) {
      const cells=[[r.key],[r.tag,r.label,r.kind,r.locator],[r.expected,r.input],[r.bindings,r.data],
        [r.cancellation,r.keyboard,r.focus],[r.severity,r.gaps],[r.status,r.observed,r.result,r.undo,r.proof],[r.defect,r.repair]];
      content.push('| '+cells.map(items=>items.filter(Boolean).map(md).join('<br>')).join(' | ')+' |');
    }
  }
  return {summary,csv,markdown:content.join('\n')+'\n'};
}
export function run(argv) {
  const {values}=parseArgs({args:argv,options:{out:{type:'string'},evidence:{type:'string'}}});
  if (!values.out?.trim()) throw Error('Pass --out <dedicated output folder>');
  const out=resolve(values.out);
  const csv=join(out,'interaction-audit.csv'),md=join(out,'interaction-audit.md');
  if (existsSync(csv)||existsSync(md)) throw Error('Choose a new output folder to avoid overwriting an audit');
  const evidence=values.evidence?JSON.parse(readFileSync(values.evidence,'utf8').replace(/^\uFEFF/,'')):[];
  const {files,rows}=collect();
  const tagged=withEvidence(rows,evidence);
  for(const proof of uniq(evidence.map(e=>e.proof))) verifyProof(dirname(resolve(values.evidence)),proof);
  const result=report(files,tagged);
  mkdirSync(out,{recursive:true});
  writeFileSync(csv,result.csv,{flag:'wx'});
  writeFileSync(md,result.markdown,{flag:'wx'});
  return result.summary;
}
if (process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(run(process.argv.slice(2)))); }
  catch(error) { console.error(clean(error.message,250)); process.exitCode=1; }
}
