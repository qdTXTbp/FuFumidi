<script setup>
import { ref } from 'vue';
import Icon from './Icon.vue';
import logoUrl from '../assets/logo.png';
const emit = defineEmits(['done']);
const busy = ref(false);
const langs = [
  { id: 'zh', label: '简体中文', sub: 'Simplified Chinese' },
  { id: 'zh-Hant', label: '繁體中文', sub: 'Traditional Chinese' },
  { id: 'en', label: 'English', sub: 'English' },
  { id: 'ja', label: '日本語', sub: 'Japanese' },
];
function choose(id) {
  if (busy.value) return;
  busy.value = true;
  emit('done', id);
}
function skip() {
  if (busy.value) return;
  busy.value = true;
  emit('done', '');
}
</script>

<template>
  <Teleport to="body">
    <div class="lang-welcome-mask" role="dialog" aria-modal="true">
      <section class="lang-welcome-card">
        <div class="lw-brand"><img class="lw-logo" :src="logoUrl" alt="FuFumidi" /><b>FuFumidi</b><span class="lw-eyebrow">FIRST RUN</span></div>
        <h1>选择界面语言</h1>
        <p class="lw-lead">Choose your language. 言語を選択してください。</p>
        <div class="lw-grid">
          <button v-for="l in langs" :key="l.id" class="lw-item" @click="choose(l.id)">
            <b>{{ l.label }}</b><small>{{ l.sub }}</small>
            <Icon name="forward" :size="14" />
          </button>
        </div>
        <div class="lw-foot">
          <button class="btn ghost sm" @click="skip">稍后使用浏览器语言</button>
          <span>可在「外观 → 界面语言」中随时修改</span>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.lang-welcome-mask { position: fixed; inset: 0; z-index: var(--z-overlay); display: grid; place-items: center; padding: var(--sp-4); background: color-mix(in srgb, var(--canvas) 66%, transparent); backdrop-filter: blur(8px); }
.lang-welcome-card { width: min(620px, 100%); padding: clamp(22px, 4vw, 36px); border: 1px solid color-mix(in srgb, var(--ornament) 45%, var(--hairline)); border-radius: var(--r-xl, 18px); background: color-mix(in srgb, var(--surface) 92%, transparent); box-shadow: var(--sh-3); color: var(--text); }
.lw-brand { display: flex; align-items: center; gap: var(--sp-2); margin-bottom: 18px; }
.lw-logo { width: 34px; height: 34px; display: block; flex: none; object-fit: contain; }
.lw-brand b { font-size: var(--fs-lg); letter-spacing: -.02em; }
.lw-eyebrow { margin-left: auto; color: var(--accent-sky); font: var(--fs-xs) var(--font-num); letter-spacing: .16em; }
.lang-welcome-card h1 { margin: 0; font-size: clamp(24px, 4vw, 34px); letter-spacing: -.03em; }
.lw-lead { margin: 8px 0 20px; color: var(--text2); font-size: var(--fs-sm); }
.lw-grid { display: grid; grid-template-columns: 1fr 1fr; gap: var(--sp-2); }
.lw-item { display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 2px var(--sp-2); padding: 14px; border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--canvas); color: var(--text); text-align: left; cursor: pointer; transition: border-color var(--motion-fast) var(--ease-out), background var(--motion-fast) var(--ease-out), transform var(--motion-fast) var(--ease-out); }
.lw-item:hover { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 7%, var(--canvas)); transform: translateY(-1px); }
.lw-item b { font-size: var(--fs-md); }
.lw-item small { grid-column: 1; color: var(--text3); font-size: var(--fs-xs); }
.lw-item svg { grid-column: 2; grid-row: 1 / span 2; color: var(--accent); }
.lw-foot { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); margin-top: 18px; color: var(--text3); font-size: var(--fs-xs); }
@media (max-width: 520px) { .lw-grid { grid-template-columns: 1fr; } .lw-foot { align-items: flex-start; flex-direction: column; } }
</style>
