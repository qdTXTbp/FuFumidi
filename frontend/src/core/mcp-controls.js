// MCP may work with the same visible feature controls as a person. Handles
// are per client and page; the client never supplies DOM selectors or events.
const targets = new Map();
let generation = 0;
const expiry = 90_000;
const deniedTree = '[data-mcp-sensitive], [inert], [aria-hidden="true"], [hidden], [data-private], ' +
  '.pc, .rh-check, .sub-fields, .sub-check, #xbe-dir, .authorization, .ai-studio, .ai-consent, .pub-rights, [data-rights], [data-dlg-consent], [data-guide="cover-authorized"], ' +
  'form[autocomplete], [contenteditable], a, iframe, .settings-panel, .settings-modal, .auth-modal, ' +
  '.account-panel, .ai-settings, .plugin-center, .login-panel, .cloud-panel, .share-dialog, .update-panel';
const protectedLabel = /(?:授权|有权使用|知悉|我已|承诺|许可|条款|隐私|密码|凭据|密钥|令牌|粘贴|剪贴板|登录|登出|注册|注销|账号|账户|反馈|更新应用|分享|上传|公开发布|发帖|发送|云端|云同步|社区|网络地址|网址|打开网页|插件|终端|命令行|执行程序|脚本|外部程序|清空|完全删除|永久删除|所有数据|激活码|配置文件|导出报告|同意|認証|認可|許可|承諾|確認済|許諾|パスワード|キーを|ログイン|ログアウト|アカウント|プラグイン|クラウド|共有|送信|アップロード|個人情報|クリップボード|\b(?:authorization|i confirm|i have|i agree|consent|agree|terms|license|log ?(?:in|out)|sign ?(?:in|out)|password|private|secret|credential|token|api.?key|cookie|access key|upload|publish|share|endpoint|url|plugin|command|executable|terminal|script|shell|clipboard|paste|community|feedback|cloud|account)\b)/i;
const pathLike = /(?:[a-z]:[\\/]|\\\\|(?:^|\s)[/~]|(?:file|https?|data|javascript):|(?:sk-|gh[pousr]_|hf_)[\w-]{8,}|[\x00-\x08\x0b\x0c\x0e-\x1f])/i;
const fields = 'button, [role="button"], [role="tab"], input, select, textarea, summary';
const dialogSelector = 'dialog[open], [role="alertdialog"], [role="dialog"], [aria-modal="true"]';
const refuse = code => ({ok:false,code});
const stale = () => refuse('stale_reference');

export function invalidateControls() { targets.clear(); }

function shown(el) {
  if (!el?.isConnected || el.closest(deniedTree) || el.hidden || !el.getClientRects().length) return false;
  if (el.checkVisibility) return el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});
  const css = getComputedStyle(el);
  return css.visibility === 'visible' && css.opacity !== '0';
}

export function inTransition(root) {
  return !!root?.querySelector('.view-leave-active,.view-enter-active,.group-tab-leave-active,.group-tab-enter-active');
}

function surface() {
  if (typeof document === 'undefined') return null;
  const dialogs = [...document.querySelectorAll(dialogSelector)].filter(el => el.getClientRects().length);
  if (dialogs.length) {
    const dialog = dialogs.at(-1);
    if (dialog.matches('[role="alertdialog"]') || !shown(dialog) ||
        protectedLabel.test(dialog.getAttribute('aria-label') || '') ||
        dialog.querySelector('[data-mcp-sensitive],input[type="password"]')) return null;
    // The general confirmation host can attest to licensing or discard edits.
    if (dialog.closest('.ed-modal-mask') && !dialog.closest('.app-main')) return null;
    return dialog.closest('.app-main') ? dialog : null;
  }
  const main = document.querySelector('main.app-main');
  return inTransition(main) ? null : main;
}

export function uiIsBlocked(app) {
  if (app.dialog || app.confirm || app.importPick || app.ui?.settingsOpen ||
      app.ui?.authOpen || app.ui?.accountOpen || app.ui?.loginOpen) return true;
  return typeof document !== 'undefined' && !surface();
}

function plain(text) { return String(text ?? '').replace(/\s+/g,' ').trim().slice(0,110); }
function caption(el) {
  const tag = el.localName;
  const parts = [el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('placeholder')];
  if (el.labels) for (const label of el.labels) {
    parts.push([...label.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join(' '));
  }
  if (tag === 'button' || tag === 'summary' || el.getAttribute('role')) parts.push(el.innerText);
  const guide = el.getAttribute('data-guide') || '';
  const all = parts.filter(Boolean).join(' ') + ' ' + guide;
  if (protectedLabel.test(all) || pathLike.test(all)) return '';
  const name = parts.map(plain).find(Boolean) || plain(guide);
  return name || '';
}
function typeFor(el) {
  if (el.localName === 'select') return el.multiple ? '' : 'select';
  if (el.localName === 'textarea') return 'text';
  if (el.localName === 'input') {
    if (el.autocomplete && el.autocomplete !== 'off') return '';
    if (['number','range'].includes(el.type)) return 'number';
    if (['radio','checkbox'].includes(el.type)) return 'toggle';
    return ['search','text'].includes(el.type) ? 'text' : '';
  }
  return el.matches('button, summary, [role="button"], [role="tab"]') ? 'button' : '';
}
function identify(el, root) {
  if (!root?.contains(el) || !shown(el) || el.matches('input[type="hidden"]') ||
      el.closest('[aria-disabled="true"]') || el.matches('button[type="submit"]') ||
      el.closest('form') || el.readOnly) return null;
  const kind = typeFor(el);
  if (!kind) return null;
  if (kind === 'toggle' && protectedLabel.test(el.closest('label')?.innerText || '')) return null;
  const label = caption(el);
  if (!label) return null;
  const desc = {kind,label,disabled:el.matches(':disabled')};
  if (kind === 'number') {
    for (const key of ['value','min','max','step']) {
      if (el[key] && Number.isFinite(Number(el[key]))) desc[key] = Number(el[key]);
    }
  } else if (kind === 'toggle') desc.checked = !!el.checked;
  else if (kind === 'select') { desc.selectedIndex = el.selectedIndex; desc.count = el.options.length; }
  else if (el.hasAttribute('aria-pressed')) desc.pressed = el.getAttribute('aria-pressed') === 'true';
  const guide = el.getAttribute('data-guide');
  if (guide && /^[a-z][a-z0-9:_-]{0,63}$/i.test(guide)) desc.guide = guide;
  return desc;
}
function signature(el, desc) {
  // Compare form contents locally for stale writes, never return text fields.
  return JSON.stringify([desc,el.value,el.name, el.options ?
    [...el.options].map(o => [o.value,o.text,o.disabled]) : null]);
}

function find(args, ctx) {
  const entry = targets.get(args.ref);
  if (!entry || entry.owner !== ctx.clientId || entry.time + expiry < Date.now() ||
      entry.page !== location.hash || entry.song !== ctx.app.currentId || entry.root !== surface()) return null;
  const desc = identify(entry.el,entry.root);
  if (!desc || desc.disabled || signature(entry.el,desc) !== entry.before) return null;
  return {el:entry.el,desc};
}

function filterPage(items, args) {
  const offset = args.offset ?? 0;
  const needle = String(args.search || '').trim().toLocaleLowerCase();
  const hits = needle ? items.filter(x => (x.desc.label + ' ' + (x.desc.guide || '')).toLocaleLowerCase().includes(needle)) : items;
  return {ok:true,offset,total:hits.length,items:hits.slice(offset,offset+Math.min(args.limit ?? 24,50))};
}
export function listControls(args, ctx) {
  const root = surface();
  if (!root) return refuse('user_interaction_required');
  const now = Date.now();
  for (const [ref,h] of targets) if (!h.el.isConnected || h.time + expiry < now) targets.delete(ref);
  const items = [];
  for (const el of root.querySelectorAll(fields)) {
    const desc = identify(el, root);
    if (desc) items.push({el,desc});
  }
  const result = filterPage(items,args);
  result.items = result.items.map(({el,desc}) => {
    if (desc.disabled) return desc;
    const ref = 'control-' + (++generation).toString(36);
    if (targets.size >= 512) targets.delete(targets.keys().next().value);
    targets.set(ref,{el,root,owner:ctx.clientId, time:now,page:location.hash,song:ctx.app.currentId,before:signature(el,desc)});
    return {...desc,ref};
  });
  return result;
}
function safeOption(el, index) {
  const o = el.options[index];
  if (!o || o.matches(':disabled') || o.disabled || o.hidden || protectedLabel.test(o.label) || pathLike.test(o.label)) return null;
  return {label:plain(o.label),optionIndex:index};
}
export function inspectOptions(args,ctx) {
  const entry = find(args,ctx);
  if (!entry || entry.desc.kind !== 'select') return stale();
  const items = [...entry.el.options].map((_,i) => safeOption(entry.el,i)).filter(Boolean);
  const result = filterPage(items.map(desc => ({desc})),args);
  result.items = result.items.map(r => r.desc);
  return result;
}

export function useControl(name,args,ctx) {
  const found = find(args,ctx);
  if (!found || ctx.signal?.aborted) return stale();
  const {el,desc} = found;
  const kind = desc.kind;
  const bad = () => refuse('invalid_control_value');
  const count = ['text','number','checked','optionIndex'].filter(k => Object.hasOwn(args,k)).length;
  if (name === 'app_activate' ? kind !== 'button' || count : count !== 1 || kind === 'button') return bad();
  if (kind === 'toggle' && (typeof args.checked !== 'boolean' || (el.type === 'radio' && !args.checked))) return bad();
  if (kind === 'select' && (!Number.isInteger(args.optionIndex) || !safeOption(el,args.optionIndex))) return bad();
  if (kind === 'number' && (!Number.isFinite(args.number) ||
      (el.min && args.number < +el.min) || (el.max && args.number > +el.max))) return bad();
  if (kind === 'text' && (typeof args.text !== 'string' || pathLike.test(args.text) ||
      (el.maxLength >= 0 && args.text.length > el.maxLength))) return bad();
  // Scroll only after all checks. Avoid clicking through a blocking overlay.
  el.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
  const box = el.getBoundingClientRect();
  const onTop = document.elementFromPoint(box.left + box.width/2, box.top + box.height/2);
  if (!onTop || !el.contains(onTop)) return refuse('control_obstructed');
  if (ctx.signal?.aborted || !find(args,ctx)) return stale();
  invalidateControls();
  if (kind === 'button') el.click();
  else if (kind === 'toggle') {
    if (el.checked !== args.checked) el.click();
  } else {
    if (kind === 'select') el.selectedIndex = args.optionIndex;
    else el.value = kind === 'number' ? String(args.number) : args.text;
    el.dispatchEvent(new Event('input',{bubbles:true}));
    if (!ctx.signal?.aborted && el.isConnected) el.dispatchEvent(new Event('change',{bubbles:true}));
  }
  return {ok:true,dispatched:true,kind};
}
