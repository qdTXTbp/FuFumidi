// ============================================================
// v-slide-tabs —— 页签容器的「共享 layoutId」滑动胶囊指示器
// ============================================================
// 参考站用 framer-motion 的 `layoutId="nav-active"` 让高亮胶囊在选项间平滑滑动。
// Vue 没有 layout 动画，这里用同一思路的轻量实现：
//   1. 在容器里放一枚绝对定位的 `.fu-tab-ind`；
//   2. 用 offsetLeft/offsetTop/offsetWidth/offsetHeight 量出当前激活项；
//   3. 写 transform / width / height，位移由 CSS 弹簧曲线（--spring-ease-base）补间；
//   4. MutationObserver 监听 class / aria-selected 变化，ResizeObserver 跟随尺寸变化。
//
// 用法（样式见 styles/motion.css 的「滑动胶囊」段）：
//   <div class="group-tabs" v-slide-tabs>…</div>              默认：描边 + 淡染
//   <div class="settings-tabs" v-slide-tabs="'solid'">…</div>  实色胶囊（激活项文字走 --on-accent）
//   <div class="pc-tabs" v-slide-tabs="{ tone: 'soft' }">…</div>
//
// 激活项识别：.on / .active / aria-selected="true" / aria-pressed="true"。
// 未找到激活项（或元素隐藏、尺寸为 0）时隐藏指示器，不报错。

const ACTIVE_SELECTOR = '.on, .active, [aria-selected="true"], [aria-pressed="true"], [aria-current="true"]';
const INDICATOR_CLASS = 'fu-tab-ind';
const INSTANCES = new WeakMap();

function readOptions(binding) {
  const v = binding && binding.value;
  if (typeof v === 'string') return { tone: v, selector: '' };
  if (v && typeof v === 'object') return { tone: v.tone || '', selector: v.selector || '' };
  return { tone: '', selector: '' };
}

function findActive(el, selector) {
  const scope = selector || ACTIVE_SELECTOR;
  for (const child of el.children) {
    if (child.classList && child.classList.contains(INDICATOR_CLASS)) continue;
    try {
      if (child.matches(scope)) return child;
    } catch (e) { /* 非法选择器：忽略，回退默认 */ }
  }
  return null;
}

function place(st, instant) {
  if (!st || st.disposed) return;
  const { el, ind, opts } = st;
  const active = findActive(el, opts.selector);
  st.active = active;
  const w = active ? active.offsetWidth : 0;
  const h = active ? active.offsetHeight : 0;
  if (!active || w <= 0 || h <= 0) {
    // 隐藏（例如标签栏被折叠 / 目标页签还没渲染）
    ind.classList.remove('is-ready');
    st.ready = false;
    return;
  }
  if (st.ro && st.observed !== active) {
    if (st.observed) { try { st.ro.unobserve(st.observed); } catch (e) { /* 忽略 */ } }
    try { st.ro.observe(active); } catch (e) { /* 忽略 */ }
    st.observed = active;
  }
  const snap = instant || !st.ready;
  if (snap) ind.style.transition = 'none';
  ind.style.width = w + 'px';
  ind.style.height = h + 'px';
  ind.style.transform = 'translate3d(' + active.offsetLeft + 'px, ' + active.offsetTop + 'px, 0)';
  if (snap) {
    // 读一次布局把无过渡的落点提交掉，再恢复 CSS 过渡，避免首次定位从 (0,0) 滑过来
    void ind.offsetWidth;
    ind.style.transition = '';
  }
  if (!st.ready) {
    st.ready = true;
    requestAnimationFrame(() => { if (st && !st.disposed) ind.classList.add('is-ready'); });
  }
}

function mount(el, binding) {
  if (typeof window === 'undefined' || !el || INSTANCES.has(el)) return;
  const opts = readOptions(binding);
  if (opts.tone) el.setAttribute('data-ind', opts.tone);

  el.classList.add('fu-slide-tabs');
  // 防御：若上次卸载不彻底留下了旧指示器，先清掉
  el.querySelectorAll(':scope > .' + INDICATOR_CLASS).forEach((n) => n.remove());
  const ind = document.createElement('span');
  ind.className = INDICATOR_CLASS;
  ind.setAttribute('aria-hidden', 'true');
  el.appendChild(ind);

  const st = {
    el, ind, opts, raf: 0, active: null, observed: null, ready: false, disposed: false,
    ro: null, mo: null, onResize: null,
  };
  st.schedule = () => {
    if (st.disposed || st.raf) return;
    st.raf = requestAnimationFrame(() => {
      st.raf = 0;
      place(st, false);
    });
  };

  place(st, true);

  // class / aria 变化 = 激活项切换；childList = 页签增删（例如按条件渲染的按钮）
  st.mo = new MutationObserver((records) => {
    for (const r of records) {
      if (r.target === ind) continue;
      if (r.type === 'childList' && r.target === el && r.addedNodes.length === 1 && r.addedNodes[0] === ind) continue;
      st.schedule();
      break;
    }
  });
  st.mo.observe(el, {
    attributes: true, attributeFilter: ['class', 'aria-selected', 'aria-pressed'],
    subtree: true, childList: true,
  });

  if (typeof ResizeObserver === 'function') {
    st.ro = new ResizeObserver(st.schedule);
    st.ro.observe(el);
  }
  st.onResize = st.schedule;
  window.addEventListener('resize', st.onResize);
  // 字体 / 缩放加载完成后尺寸会变，补一次
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => st.schedule()).catch(() => {});
  }

  INSTANCES.set(el, st);
}

function update(el, binding) {
  const st = INSTANCES.get(el);
  if (!st) { mount(el, binding); return; }
  // Vue replaces the class attribute when a host switches layouts. Keep the
  // indicator under the button labels after that patch (e.g. Vocal editor → Training).
  if (!el.classList.contains('fu-slide-tabs')) el.classList.add('fu-slide-tabs');
  const next = readOptions(binding);
  const changed = next.tone !== st.opts.tone || next.selector !== st.opts.selector;
  st.opts = next;
  if (next.tone) el.setAttribute('data-ind', next.tone);
  else el.removeAttribute('data-ind');
  if (changed) {
    // 样式档位切换：直接落位，不播放滑动
    st.ind.style.transition = 'none';
    place(st, true);
    st.ind.style.transition = '';
  } else {
    // 宿主组件重渲染：等 DOM 补丁完成，按新激活项平滑滑过去
    st.schedule();
  }
}

function unmount(el) {
  const st = INSTANCES.get(el);
  if (st) {
    st.disposed = true;
    if (st.raf) cancelAnimationFrame(st.raf);
    if (st.mo) st.mo.disconnect();
    if (st.ro) st.ro.disconnect();
    if (st.onResize) window.removeEventListener('resize', st.onResize);
    INSTANCES.delete(el);
  }
  if (el) {
    el.classList.remove('fu-slide-tabs');
    el.removeAttribute('data-ind');
    el.querySelectorAll(':scope > .' + INDICATOR_CLASS).forEach((n) => n.remove());
  }
}

export const vSlideTabs = {
  mounted: mount,
  updated: update,
  unmounted: unmount,
};

export default vSlideTabs;
