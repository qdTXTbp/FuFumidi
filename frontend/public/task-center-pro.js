(function () {
  'use strict';
  var HOST_ID = 'fufumidi-task-center-pro';
  var HIDE_ID = 'fufumidi-task-center-pro-hide';
  var HISTORY_KEY = 'fufumidi_task_history_v2';
  var MAX_HISTORY = 240;
  var booted = false;

  function boot() {
    if (booted) return;
    var bridge = window.fuBridge;
    if (!bridge || !bridge.tasks || typeof bridge.tasks.list !== 'function') {
      setTimeout(boot, 600);
      return;
    }
    try { init(bridge.tasks); } catch (e) { try { console.warn('[task-center-pro] init failed', e); } catch (_) {} }
  }

  function init(tasksApi) {
    booted = true;
    var host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;z-index:2147483000;pointer-events:none;font:13px/1.5 system-ui,"Microsoft YaHei",sans-serif';
    var shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = [
      '<style>',
      ':host{font:13px/1.5 system-ui,"Microsoft YaHei",sans-serif}',
      '[hidden]{display:none!important}',
      '.fab,.edge{display:none!important}',
      '.wrap{position:fixed;inset:0;font:13px/1.5 system-ui,"Microsoft YaHei",sans-serif;color:var(--text,#e9eef7);pointer-events:none}',
      '.fab{width:38px;height:38px;border-radius:999px;border:1px solid color-mix(in srgb,var(--accent-sky,#6fa9e8) 22%,var(--hairline,var(--hairline,#2b3a50)));background:color-mix(in srgb,var(--surface,#0f1b2c) 88%,transparent);color:var(--text2,#cfd8e6);display:flex;align-items:center;justify-content:center;cursor:grab;box-shadow:0 8px 22px #0007;position:fixed;left:calc(100vw - 64px);top:calc(100vh - 100px);pointer-events:auto;touch-action:none;user-select:none;backdrop-filter:blur(10px);transition:border-color .16s,color .16s,box-shadow .16s}',
      '.fab:hover{border-color:color-mix(in srgb,var(--accent-sky,#6fa9e8) 46%,var(--hairline,var(--hairline,#2b3a50)));color:var(--accent-sky,#8fc2ff)}',
      '.fab svg{display:block}',
      '.badge{position:absolute;top:-5px;right:-5px;min-width:16px;height:16px;border-radius:999px;background:var(--accent-sapphire,#4f94e0);color:var(--on-sapphire,#fff);font-size:10px;line-height:16px;text-align:center;padding:0 3px;box-sizing:border-box;font-family:var(--font-num,ui-monospace),monospace}',
      '.panel{position:fixed;left:12px;top:12px;width:min(520px,calc(100vw - 24px));max-height:min(78vh,720px);overflow:auto;background:color-mix(in srgb,var(--surface,#0d1726) 94%,transparent);border:1px solid var(--hairline,#26374e);border-radius:var(--r-lg,14px);box-shadow:var(--shadow-lg,0 22px 64px #000b);padding:14px;box-sizing:border-box;pointer-events:auto;backdrop-filter:blur(18px)}',
      '.head{display:flex;align-items:center;gap:8px;margin-bottom:8px}',
      '.head b{font-size:16px}.grow{flex:1}',
      '.sub{color:var(--text3,#92a0b4);font-size:12px}',
      '.btn{border:1px solid var(--hairline,#2b3a50);background:var(--surface,#142236);color:var(--text2,#dbe6f7);border-radius:8px;padding:6px 10px;font-size:12px;cursor:pointer}',
      '.btn:hover{border-color:var(--accent-sky,#4f94e0);color:var(--text,#fff)}.btn.primary{background:#2f6fb8;border-color:#2f6fb8;color:#fff}',
      '.btn.danger{color:#ffb4b4;border-color:#633039}.btn.ghost{background:transparent}',
      '.stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:8px 0 10px}',
      '.stat{border:1px solid var(--hairline,#22344a);background:var(--surface,#0e1a2a);border-radius:9px;padding:8px}',
      '.stat .n{font-size:18px;font-weight:700;line-height:1.2}.stat .l{font-size:11px;color:var(--text3,#8f9db1);margin-top:2px}',
      '.tools{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin:8px 0}',
      '.search{flex:1;min-width:140px;height:30px;border:1px solid var(--hairline,#2b3a50);border-radius:8px;background:var(--canvas,#101b2b);color:var(--text,#e9eef7);padding:0 9px;font-size:12px;outline:none}',
      '.search:focus{border-color:#4f94e0}',
      'select{height:30px;border:1px solid var(--hairline,#2b3a50);border-radius:8px;background:var(--canvas,#101b2b);color:var(--text2,#cfd8e6);font-size:12px;padding:0 6px}',
      '.tabs{display:flex;gap:4px;flex-wrap:wrap;border-bottom:1px solid #1f3046;padding-bottom:7px;margin-bottom:8px}',
      '.tab{border:0;background:transparent;color:var(--text3,#8f9db1);border-radius:6px;padding:5px 9px;font-size:12px;cursor:pointer}',
      '.tab.on{background:var(--surface,#17273c);color:var(--text,#fff)}.tab i{font-style:normal;color:#6fa9e8;margin-left:3px}',
      '.list{display:flex;flex-direction:column;gap:8px}.empty{color:var(--text3,#8f9db1);text-align:center;padding:26px 10px}',
      '.item{border:1px solid var(--hairline,#22344a);background:#0d1726;border-radius:10px;padding:9px 10px}',
      '.item.run{border-color:#2e5c86}.item.err{border-color:#6b3039}',
      '.row{display:flex;align-items:center;gap:7px}.icon{width:22px;height:22px;border-radius:6px;display:grid;place-items:center;background:#16263b;color:#8fc2ff;font-size:12px;flex:none}',
      '.title{flex:1;min-width:0;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.status{font-size:11px;color:var(--text3,#8f9db1);flex:none}.status.running{color:#8fc2ff}.status.done{color:#8fe0b0}.status.error{color:#ffaaaa}.status.canceled{color:#c5b48a}',
      '.meta{color:var(--text3,#8f9db1);font-size:11px;margin:4px 0 6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.bar{height:4px;background:#1a2a40;border-radius:999px;overflow:hidden;margin:4px 0}',
      '.bar i{display:block;height:100%;background:#4f94e0;width:0;transition:width .25s}',
      '.err{color:#ffb4b4;font-size:11px;margin:4px 0;word-break:break-word}',
      '.actions{display:flex;gap:5px;flex-wrap:wrap;margin-top:5px}',
      '.logs{border-top:1px solid #1e2f45;margin-top:7px;padding-top:6px;font:11px/1.5 ui-monospace,Consolas,monospace;color:#a9b7c8;white-space:pre-wrap;max-height:120px;overflow:auto}',
      '.res{color:#a9d1ff;font-size:11px;margin-top:4px;word-break:break-all}',
      '.edge{position:fixed;width:26px;height:52px;border:0;background:color-mix(in srgb,var(--surface,#0f1b2c) 82%,transparent);color:var(--text2,#cfd8e6);cursor:pointer;pointer-events:auto;box-shadow:0 8px 22px #0006;display:flex;align-items:center;justify-content:center;backdrop-filter:blur(10px)}.edge.left{left:0;border-radius:0 var(--r-lg,14px) var(--r-lg,14px) 0;border-right:1px solid var(--hairline,var(--hairline,#2b3a50))}.edge.right{right:0;border-radius:var(--r-lg,14px) 0 0 var(--r-lg,14px);border-left:1px solid var(--hairline,var(--hairline,#2b3a50))}',
      '@media(max-width:560px){.stats{grid-template-columns:repeat(2,1fr)}.panel{width:calc(100vw - 24px)}}',
      '</style>',
      '<div class="wrap">',
      '<div class="panel" hidden>',
      '<div class="head"><b>任务中心</b><span class="sub">Task Center</span><span class="grow"></span><button class="btn ghost" data-act="refresh">刷新</button><button class="btn ghost" data-act="cancelall">取消全部</button><button class="btn ghost" data-act="export">导出报告</button><button class="btn danger" data-act="clear">清除已完成</button><button class="btn ghost" data-act="close">关闭</button></div>',
      '<div class="stats"></div>',
      '<div class="tools"><input class="search" placeholder="搜索标题、类型、错误..." /><select data-role="kind"><option value="all">全部类型</option></select><select data-role="sort"><option value="new">最新优先</option><option value="long">耗时最长</option><option value="name">名称</option></select></div>',
      '<div class="tabs"><button class="tab on" data-filter="all">全部</button><button class="tab" data-filter="running">进行中</button><button class="tab" data-filter="done">已完成</button><button class="tab" data-filter="error">失败</button><button class="tab" data-filter="canceled">已取消</button></div>',
      '<div class="list"></div>',
      '</div>',
      '<button class="fab" data-act="toggle" title="任务中心"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="3"></rect><path d="M8 9h8M8 13h8M8 17h5"></path></svg><span class="badge" hidden>0</span></button>',
      '<button class="edge" data-act="restore" title="任务中心" hidden>▣</button>',
      '</div>'
    ].join('');
    document.documentElement.appendChild(host);

    var hide = document.getElementById(HIDE_ID);
    if (!hide) { hide = document.createElement('style'); hide.id = HIDE_ID; hide.textContent = 'html.tc-pro-ready .task-center .tc-panel{display:none!important}'; document.head.appendChild(hide); }
    document.documentElement.classList.add('tc-pro-ready');

    var panel = shadow.querySelector('.panel');
    var listEl = shadow.querySelector('.list');
    var statsEl = shadow.querySelector('.stats');
    var badge = shadow.querySelector('.badge');
    var search = shadow.querySelector('.search');
    var kindSel = shadow.querySelector('[data-role="kind"]');
    var sortSel = shadow.querySelector('[data-role="sort"]');
    var state = { tasks: [], filter: 'all', kind: 'all', q: '', sort: 'new', expanded: new Set() };
    var off = null;
    var saveTimer = 0;
    var history = loadHistory();
    var BALL_KEY = 'fufumidi_task_ball_pro_v1';
    var ball = (function(){ try { var j=JSON.parse(localStorage.getItem(BALL_KEY)||'null'); if(j&&typeof j==='object') return {x:Number(j.x)||0,y:Number(j.y)||0,hidden:(j.hidden==='left'||j.hidden==='right')?j.hidden:''}; } catch(e){} return {x:0,y:0,hidden:''}; })();
    var fab = shadow.querySelector('.fab');
    var edge = shadow.querySelector('.edge');
    var dragging = false, dragStart = null, moved = false, suppressClick = false;
    function clampBall(x,y) { var w=window.innerWidth,h=window.innerHeight; return {x:Math.max(8,Math.min(w-56,Number(x)||8)),y:Math.max(8,Math.min(h-64,Number(y)||8))}; }
    function saveBall() { try { localStorage.setItem(BALL_KEY, JSON.stringify(ball)); } catch(e){} }
    function positionPanel() {
      if (panel.hidden) return;
      var anchor=document.querySelector('.task-center .tc-fab') || document.querySelector('.task-center .tc-edge');
      if(!anchor){ panel.hidden=true; return; }
      var ar=anchor.getBoundingClientRect();
      var vw=window.innerWidth, vh=window.innerHeight, w=Math.min(520, vw-24);
      panel.style.width=w+'px'; panel.style.right='auto'; panel.style.bottom='auto';
      var pr=panel.getBoundingClientRect();
      var left=ar.x+ar.width-w; if(left<12) left=12; if(left+w>vw-12) left=vw-w-12;
      var top=ar.y-pr.height-12; if(top<12) top=Math.min(vh-pr.height-12, ar.y+ar.height+58);
      panel.style.left=left+'px'; panel.style.top=Math.max(12,top)+'px';
    }
    function applyBall() {
      if (!ball.x && !ball.y) { ball.x=window.innerWidth-64; ball.y=window.innerHeight-100; }
      var pp=clampBall(ball.x,ball.y); ball.x=pp.x; ball.y=pp.y;
      fab.style.left=ball.x+'px'; fab.style.top=ball.y+'px'; fab.style.right='auto'; fab.style.bottom='auto';
      if (ball.hidden) {
        fab.hidden=true; edge.hidden=false; panel.hidden=true; edge.className='edge '+ball.hidden;
        edge.style.top=Math.max(70,Math.min(window.innerHeight-84,ball.y))+'px';
      } else {
        fab.hidden=false; edge.hidden=true; positionPanel();
      }
    }
    function hideBall(side) { ball.hidden=side; ball.x=side==='left'?8:window.innerWidth-56; saveBall(); applyBall(); }
    function restoreBall() { ball.hidden=''; ball.x=ball.x<window.innerWidth/2?8:window.innerWidth-56; ball=clampBall(ball.x,ball.y); saveBall(); applyBall(); }
    function togglePanel() { if(suppressClick){suppressClick=false;return;} panel.hidden=!panel.hidden; if(!panel.hidden){positionPanel();refresh();} }
    function startDrag(e) { if(e.button!=null&&e.button!==0)return; dragStart={x:e.clientX,y:e.clientY,left:ball.x,top:ball.y}; dragging=true; moved=false; try{e.currentTarget.setPointerCapture(e.pointerId)}catch(err){} }
    function moveDrag(e) { if(!dragging||!dragStart)return; var dx=e.clientX-dragStart.x,dy=e.clientY-dragStart.y; if(Math.abs(dx)+Math.abs(dy)>3)moved=true; var p=clampBall(dragStart.left+dx,dragStart.top+dy); ball.x=p.x; ball.y=p.y; fab.style.left=ball.x+'px'; fab.style.top=ball.y+'px'; }
    function endDrag() { if(!dragging)return; dragging=false; if(!moved)return; suppressClick=true; setTimeout(function(){ suppressClick=false; }, 350); if(ball.x<=24)hideBall('left'); else if(ball.x>=window.innerWidth-72)hideBall('right'); else { saveBall(); applyBall(); } }
    function cancelDrag() { dragging=false; dragStart=null; }

    function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]; }); }
    function fmtDur(ms) { var s=Math.max(0,Math.round((Number(ms)||0)/1000)); return s<60?s+'s':Math.floor(s/60)+':'+String(s%60).padStart(2,'0'); }
    function resultPath(t) { if(!t)return ''; if(t.resultPath)return String(t.resultPath); var r=t.result; if(!r)return ''; return String(r.out||r.path||r.target||r.manifestPath||r.file||''); }
    function kindLabel(k) { return ({transcribe:'转录',download:'下载',model:'模型',render:'渲染',export:'导出',update:'更新',omr:'识谱',separate:'分离',convert:'转换',task:'任务',demo:'演示'}[k]||k||'任务'); }
    function statusLabel(s) { return ({running:'进行中',done:'已完成',error:'失败',canceled:'已取消'}[s]||s); }
    function iconOf(k) { return ({transcribe:'♪',download:'↓',model:'◈',render:'▶',export:'⇩',update:'↻',omr:'♬',separate:'≋',convert:'⇄',task:'▣',demo:'▣'}[k]||'▣'); }
    function clean(t) {
      return { id:String(t.id||''), kind:String(t.kind||'task'), title:String(t.title||''), status:String(t.status||'done'), progress:Number(t.progress)||0, startedAt:Number(t.startedAt)||Date.now(), endedAt:Number(t.endedAt)||null, error:t.error?String(t.error):'', logs:Array.isArray(t.logs)?t.logs.slice(-30).map(function(x){return String(x)}):[], cancelable:!!t.cancelable, resultPath:resultPath(t) };
    }
    function loadHistory() {
      try { var a=JSON.parse(localStorage.getItem(HISTORY_KEY)||'[]'); return (Array.isArray(a)?a:[]).map(clean).filter(function(x){return x.id}).map(function(x){ if(x.status==='running'){ x.status='canceled'; x.endedAt=x.endedAt||Date.now(); x.error=x.error||'应用已重启，任务已中断'; } return x; }); } catch(e){ return []; }
    }
    function saveHistorySoon() {
      if (saveTimer) return;
      saveTimer=setTimeout(function(){ saveTimer=0; try { var all=merge(state.tasks, history).slice(0,MAX_HISTORY); localStorage.setItem(HISTORY_KEY,JSON.stringify(all)); } catch(e){} },800);
    }
    function merge(live, hist) {
      var m=new Map();
      (hist||[]).forEach(function(t){ if(t&&t.id)m.set(t.id,t); });
      (live||[]).forEach(function(t){ if(t&&t.id)m.set(t.id,clean(t)); });
      return Array.from(m.values());
    }
    function setTasks(arr) {
      state.tasks=merge(arr||[], history).map(clean);
      history=state.tasks.slice(0,MAX_HISTORY);
      saveHistorySoon(); render();
    }
    function counts() {
      var c={running:0,done:0,error:0,canceled:0,total:state.tasks.length,totalMs:0};
      state.tasks.forEach(function(t){ c[t.status]=(c[t.status]||0)+1; if(t.endedAt&&t.startedAt)c.totalMs+=Math.max(0,t.endedAt-t.startedAt); });
      return c;
    }
    function filtered() {
      var q=state.q.trim().toLowerCase();
      var a=state.tasks.filter(function(t){
        if(state.filter!=='all'&&t.status!==state.filter)return false;
        if(state.kind!=='all'&&t.kind!==state.kind)return false;
        if(q&&!(t.title+' '+t.kind+' '+t.error).toLowerCase().includes(q))return false;
        return true;
      });
      if(state.sort==='long')a.sort(function(x,y){return (y.endedAt||Date.now())-y.startedAt-((x.endedAt||Date.now())-x.startedAt)});
      else if(state.sort==='name')a.sort(function(x,y){return x.title.localeCompare(y.title)});
      else a.sort(function(x,y){return (y.startedAt||0)-(x.startedAt||0)});
      return a;
    }
    function render() {
      var c=counts();
      badge.hidden=!c.running; badge.textContent=String(c.running);
      statsEl.innerHTML = [
        ['进行中',c.running],['已完成',c.done],['失败',c.error],['累计耗时',fmtDur(c.totalMs)]
      ].map(function(x){return '<div class="stat"><div class="n">'+esc(x[1])+'</div><div class="l">'+esc(x[0])+'</div></div>'}).join('');
      var kinds=Array.from(new Set(state.tasks.map(function(t){return t.kind}))).filter(Boolean);
      kindSel.innerHTML='<option value="all">全部类型</option>'+kinds.map(function(k){return '<option value="'+esc(k)+'">'+esc(kindLabel(k))+'</option>'}).join('');
      kindSel.value=state.kind;
      var a=filtered();
      if(!a.length){ listEl.innerHTML='<div class="empty">暂无任务</div>'; return; }
      var top=panel.scrollTop;
      listEl.innerHTML=a.slice(0,180).map(function(t){
        var p=Math.max(0,Math.min(1,Number(t.progress)||0));
        var rp=resultPath(t);
        var open=state.expanded.has(t.id);
        var cls='item'+(t.status==='running'?' run':'')+(t.status==='error'?' err':'');
        return '<div class="'+cls+'">'+
          '<div class="row"><span class="icon">'+esc(iconOf(t.kind))+'</span><span class="title" title="'+esc(t.title)+'">'+esc(t.title)+'</span><span class="status '+esc(t.status)+'">'+esc(statusLabel(t.status))+'</span></div>'+
          '<div class="meta">'+esc(kindLabel(t.kind))+' · '+esc(fmtDur((t.endedAt||Date.now())-t.startedAt))+ (t.status==='running'&&p>0?' · 剩余约 '+esc(fmtDur(((Date.now()-t.startedAt)/p)*(1-p))):'')+'</div>'+
          '<div class="bar"><i style="width:'+Math.round(p*100)+'%"></i></div>'+
          (t.error?'<div class="err">'+esc(t.error)+'</div>':'')+
          (rp?'<div class="res">输出：'+esc(rp)+'</div>':'')+
          '<div class="actions">'+
            (t.status==='running'&&t.cancelable?'<button class="btn danger" data-act="cancel" data-id="'+esc(t.id)+'">取消</button>':'')+
            (rp?'<button class="btn" data-act="open" data-id="'+esc(t.id)+'">打开输出</button>':'')+
            '<button class="btn ghost" data-act="copy" data-id="'+esc(t.id)+'">复制信息</button>'+
            '<button class="btn ghost" data-act="expand" data-id="'+esc(t.id)+'">'+(open?'收起日志':'日志')+'</button>'+
          '</div>'+
          (open?'<div class="logs">'+esc((t.logs||[]).join('\n')||'暂无日志')+'</div>':'')+
        '</div>';
      }).join('');
      panel.scrollTop=top;
      positionPanel();
    }

    async function refresh() {
      try { var a=await tasksApi.list(); setTasks(a||[]); } catch(e) { setTasks([]); }
    }
    async function cancel(id) { try { await tasksApi.cancel(id); await refresh(); } catch(e){} }
    async function clearFinished() {
      try { await tasksApi.clearFinished(); } catch(e){}
      state.tasks=state.tasks.filter(function(t){return t.status==='running'});
      history=history.filter(function(t){return t.status==='running'});
      try { localStorage.setItem(HISTORY_KEY,JSON.stringify(history)); } catch(e){}
      render();
    }
    async function cancelAll() {
      var running=state.tasks.filter(function(t){return t.status==='running'&&t.cancelable});
      for(var i=0;i<running.length;i++){ try{await tasksApi.cancel(running[i].id)}catch(e){} }
      await refresh();
    }
    function exportReport() {
      try {
        var blob=new Blob([JSON.stringify({exportedAt:new Date().toISOString(),tasks:state.tasks},null,2)],{type:'application/json'});
        var a=document.createElement('a'); a.href=URL.createObjectURL(blob); a.download='fufumidi-tasks-'+Date.now()+'.json'; a.click(); setTimeout(function(){URL.revokeObjectURL(a.href)},1000);
      } catch(e){}
    }
    function copyTask(id) {
      var t=state.tasks.find(function(x){return x.id===id}); if(!t)return;
      try { navigator.clipboard.writeText(JSON.stringify(t,null,2)); } catch(e){}
    }
    function onAction(e) {
      var b=e.target.closest('button'); if(!b)return;
      var act=b.getAttribute('data-act'); var id=b.getAttribute('data-id');
      if(act==='toggle'){ togglePanel(); }
      else if(act==='restore'){ restoreBall(); }
      else if(act==='close'){ panel.hidden=true; }
      else if(act==='refresh') refresh();
      else if(act==='export') exportReport();
      else if(act==='clear') clearFinished();
      else if(act==='cancelall') cancelAll();
      else if(act==='cancel') cancel(id);
      else if(act==='open'){ var t=state.tasks.find(function(x){return x.id===id}); var rp=t&&resultPath(t); if(rp){try{window.fuBridge.openOutput(rp)}catch(e){}} }
      else if(act==='copy') copyTask(id);
      else if(act==='expand'){ if(state.expanded.has(id))state.expanded.delete(id); else state.expanded.add(id); render(); }
    }
    shadow.addEventListener('click', onAction);
    shadow.querySelectorAll('.tab').forEach(function(b){ b.addEventListener('click', function(){ state.filter=b.getAttribute('data-filter'); shadow.querySelectorAll('.tab').forEach(function(x){x.classList.toggle('on',x===b)}); render(); }); });
    search.addEventListener('input', function(){ state.q=search.value; render(); });
    kindSel.addEventListener('change', function(){ state.kind=kindSel.value; render(); });
    sortSel.addEventListener('change', function(){ state.sort=sortSel.value; render(); });
    panel.addEventListener('scroll', function(){ /* keep native */ });

    fab.addEventListener('pointerdown', startDrag);
    fab.addEventListener('pointermove', moveDrag);
    fab.addEventListener('pointerup', endDrag);
    fab.addEventListener('pointercancel', cancelDrag);
    fab.addEventListener('lostpointercapture', function(){ if(dragging) endDrag(); });
    // 指针捕获在 Shadow DOM/跨窗口边界上可能丢失；窗口级兜底保证松手也能吸附
    window.addEventListener('pointermove', moveDrag, true);
    window.addEventListener('pointerup', endDrag, true);
    window.addEventListener('pointercancel', cancelDrag, true);
    window.addEventListener('resize', function(){ var pp=clampBall(ball.x,ball.y); ball.x=pp.x; ball.y=pp.y; applyBall(); });
    // 完全复用原任务中心的小球/贴边逻辑；只隐藏原面板，增强面板由原小球触发
    var restoredOnce=false;
    function bindOriginalBall(){
      var oedge=document.querySelector('.task-center .tc-edge');
      if(oedge && !oedge.__tcproEdge){
        oedge.__tcproEdge=true;
        oedge.addEventListener('click', function(){ panel.hidden=true; setTimeout(bindOriginalBall,300); }, true);
      }
      var ofab=document.querySelector('.task-center .tc-fab');
      if(!ofab) return;
      if(ofab.__tcproFab) return;
      ofab.__tcproFab=true;
      var odown=false, omoved=false, osx=0, osy=0;
      ofab.addEventListener('pointerdown', function(e){ odown=true; omoved=false; osx=e.clientX; osy=e.clientY; panel.hidden=true; }, true);
      ofab.addEventListener('pointermove', function(e){ if(odown && (Math.abs(e.clientX-osx)+Math.abs(e.clientY-osy)>3)) omoved=true; }, true);
      ofab.addEventListener('pointerup', function(){ odown=false; }, true);
      // click 由文档级委托处理，避免和逐元素监听重复触发
    }
    bindOriginalBall();
    if(!document.querySelector('.task-center .tc-fab') && !restoredOnce){
      restoredOnce=true;
      var oe=document.querySelector('.task-center .tc-edge');
      if(oe){ oe.click(); setTimeout(bindOriginalBall,350); }
    }
    // Pro 脚本可能早于 Vue 挂载任务中心；等原组件出现后再绑定/恢复一次
    var bindTries=0;
    var bindTimer=setInterval(function(){
      bindTries++;
      var f=document.querySelector('.task-center .tc-fab');
      if(f){ bindOriginalBall(); clearInterval(bindTimer); return; }
      var ed=document.querySelector('.task-center .tc-edge');
      if(ed && !restoredOnce){ restoredOnce=true; ed.click(); setTimeout(bindOriginalBall,300); }
      if(bindTries>40) clearInterval(bindTimer);
    }, 250);
    applyBall();
    // 用文档级委托绑定原任务中心小球：原组件可能晚于本脚本挂载，逐元素绑定会漏
    var gdown=false, gmoved=false, gsx=0, gsy=0;
    document.addEventListener('pointerdown', function(e){
      if(e.target.closest && e.target.closest('.task-center .tc-fab')){ gdown=true; gmoved=false; gsx=e.clientX; gsy=e.clientY; panel.hidden=true; }
    }, true);
    document.addEventListener('pointermove', function(e){
      if(gdown && (Math.abs(e.clientX-gsx)+Math.abs(e.clientY-gsy)>3)) gmoved=true;
    }, true);
    document.addEventListener('pointerup', function(){ gdown=false; }, true);
    document.addEventListener('click', function(e){
      var fab=e.target.closest && e.target.closest('.task-center .tc-fab');
      if(fab){ if(gmoved){ gmoved=false; return; } e.preventDefault(); e.stopImmediatePropagation(); togglePanel(); return; }
      var edge=e.target.closest && e.target.closest('.task-center .tc-edge');
      if(edge){ panel.hidden=true; }
    }, true);
    try { off=tasksApi.onUpdate(function(ev){ if(ev&&Array.isArray(ev.tasks)) setTasks(ev.tasks); }); } catch(e){}
    refresh();
    setInterval(refresh, 5000);
    window.addEventListener('beforeunload', function(){ try{if(off)off()}catch(e){} });
    // 首次挂载后保留原任务中心作为降级；本 UI 初始化成功才隐藏它
    render();
  }

  // 首屏之后再初始化任务中心，避免和曲库/播放器争启动资源
  function scheduleBoot(){
    var run=function(){ setTimeout(boot, 700); };
    if (document.readyState==='complete') run();
    else window.addEventListener('load', run, { once: true });
  }
  scheduleBoot();
})()