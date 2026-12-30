'use strict';

// Single, window-scoped request. A stale renderer, a secondary window or an
// unsolicited IPC reply must never close the main application.
const controllers = new WeakMap();
let sequence = 0;

function normalizeCloseAction(value) {
  return value === 'tray' || value === 'quit' ? value : 'ask';
}

function registerCloseIpc(ipcMain) {
  ipcMain.handle('win:answerClose', (event, reply) => {
    const controller = controllers.get(event.sender);
    if (!controller || (event.senderFrame && event.senderFrame !== event.sender.mainFrame)) {
      return { ok: false, code: 'stale' };
    }
    return controller.answer(reply);
  });
}

const nativeLabels = {
  zh: ['关闭 FuFumidi', '关闭主窗口时要怎么做？', '最小化到托盘', '退出应用', '取消', '记住我的选择',
    '退出将中断正在运行的任务，并丢失未保存的更改。', '设置保存失败，请重试。'],
  en: ['Close FuFumidi', 'What should happen when you close the main window?', 'Minimize to tray',
    'Quit app', 'Cancel', 'Remember my choice', 'Quitting interrupts active tasks and discards unsaved changes.',
    'Could not save your preference. Please try again.'],
  ja: ['FuFumidi を閉じる', 'メインウィンドウを閉じるときの動作を選択してください。', 'トレイに最小化',
    'アプリを終了', 'キャンセル', '選択を記憶する', '終了すると実行中のタスクが中断され、未保存の変更が失われます。',
    '設定を保存できませんでした。もう一度お試しください。'],
};

function attachWindowClose({win,app,readSettings,writeSettings,hasTray,dialog,reveal=()=>{},hasTasks=()=>false}) {
  const wc = win.webContents;
  let pending = null, watchdog, closing = false, discard = false, exitRequested = false;
  const alive = () => !win.isDestroyed() && !wc.isDestroyed();
  const settings = () => {
    try { return readSettings() || {}; } catch { return {}; }
  };
  const labels = () => nativeLabels[settings().lang] || nativeLabels.zh;
  function busy() {
    try { return !!hasTasks(); } catch { return true; }
  }
  function clear() {
    clearTimeout(watchdog);
    pending = null;
  }

  function finish(action, remember, confirmed) {
    if (action === 'tray' && !hasTray()) return {ok:false,code:'no-tray'};
    if (remember) {
      try {
        // Read again. Other settings may have changed while the question was open.
        writeSettings({...readSettings(), window_close_action:action});
      } catch { return {ok:false,code:'save'}; }
    }
    clear();
    if (action === 'tray') {
      win.hide();
    } else if (action === 'quit') {
      closing = true;
      discard = confirmed;
      // Let the IPC resolve before native close dispatches beforeunload.
      setImmediate(() => {
        if (!alive() || app.isQuiting) return;
        exitRequested = true;
        try { win.close(); }
        finally { closing = false; }
      });
    }
    return {ok:true};
  }

  // Only used when the renderer is still loading or cannot show the themed dialog.
  async function fallback(request) {
    if (pending !== request || !alive() || app.isQuiting) return;
    request.native = true;
    const [title,message,tray,quit,cancel,remember,detail,saveError] = labels();
    const offerTray = request.mode === 'ask' && hasTray();
    const actions = offerTray ? ['tray','quit','cancel'] : ['quit','cancel'];
    try {
      reveal();
      const result = await dialog.showMessageBox(win,{
        type:'question',title,message,detail,buttons:offerTray?[tray,quit,cancel]:[quit,cancel],
        defaultId:actions.length-1,cancelId:actions.length-1,noLink:true,
        ...(request.mode === 'ask'?{checkboxLabel:remember,checkboxChecked:false}:{}),
      });
      if (pending !== request || !alive() || app.isQuiting) return;
      const action=actions[result.response] || 'cancel';
      const outcome=finish(action,action!=='cancel' && request.mode==='ask' && result.checkboxChecked===true,request.blocked===true);
      if (!outcome.ok) {
        clear();
        if (outcome.code==='save') await dialog.showMessageBox(win,{type:'error',title,message:saveError});
      }
    } catch { clear(); }
  }

  function request(explicitQuit=false,blocked=false) {
    if (pending || closing || !alive() || app.isQuiting) return;
    const mode=explicitQuit?'quit':normalizeCloseAction(settings().window_close_action);
    if (mode==='tray' && hasTray()) { win.hide(); return; }
    const tasks=busy();
    const next=pending={id:++sequence,mode:mode==='quit'?'quit':'ask',tray:hasTray(),tasks,blocked};
    if (wc.isCrashed() || wc.isLoadingMainFrame()) { void fallback(next); return; }
    watchdog=setTimeout(()=>void fallback(next),3500);
    watchdog.unref?.();
    try { wc.send('win:closeRequest',{...next}); }
    catch { clearTimeout(watchdog); void fallback(next); }
  }

  function answer(reply) {
    if (!pending || pending.native || !alive() || app.isQuiting || reply?.id!==pending.id) {
      return {ok:false,code:'stale'};
    }
    const {action}=reply;
    if (action==='shown') {
      clearTimeout(watchdog);
      if (reply.visible===true) reveal();
      return {ok:true};
    }
    if (!['cancel','tray','quit'].includes(action)) return {ok:false,code:'invalid'};
    if (action==='tray' && !pending.tray) return {ok:false,code:'no-tray'};
    // New work can begin in the interval between opening the dialog and clicking Quit.
    if (action==='quit' && reply.confirmed!==true && (pending.tasks || pending.blocked || busy())) {
      pending.tasks=true;
      return {ok:false,code:'confirm'};
    }
    const remember=action!=='cancel' && pending.mode==='ask' && reply.remember===true;
    return finish(action,remember,action==='quit' && reply.confirmed===true);
  }

  const controller={answer,quit:()=>request(true)};
  controllers.set(wc,controller);
  win.on('close',event=>{
    if (app.isQuiting || closing) return;
    event.preventDefault();
    request();
  });
  wc.on('did-start-navigation',(_event,_url,inPlace,mainFrame)=>{
    if (mainFrame && !inPlace) clear();
  });
  wc.on('render-process-gone',clear);
  wc.on('will-prevent-unload',event=>{
    if (!exitRequested) return;
    if (discard) { event.preventDefault(); return; }
    // A document may have become dirty between the user's click and native close.
    // Honor its veto and send a fresh warning rather than silently discarding it.
    exitRequested=false;
    setImmediate(()=>{ if(alive() && !app.isQuiting) request(true,true); });
  });
  win.once('closed',()=>{
    clear();
    controllers.delete(wc);
    // Explicitly quit even if a secondary guide window is still open.
    if (exitRequested) setImmediate(()=>{ if(!app.isQuiting) app.quit(); });
  });
  return controller;
}

module.exports={attachWindowClose,registerCloseIpc,normalizeCloseAction};
