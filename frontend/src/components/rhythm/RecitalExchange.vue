<script setup>
import { computed, onMounted, onBeforeUnmount, ref } from 'vue';
import { t } from '../../core/i18n.js';
import { THEME_PRICE, BAND_BONUSES } from '../../core/rhythm/rewards.js';
import { BANDS } from '../../core/rhythm/evaluation.js';
import Icon from '../Icon.vue';
import RecitalSwatch from './RecitalSwatch.vue';
import RecitalCoin from './RecitalCoin.vue';

const props=defineProps({wallet:{type:Object,required:true},offer:{type:Object,required:true},busy:Boolean,issue:String});
const emit=defineEmits(['dismiss','redeem']);
const dialog=ref(null);
const remaining=computed(()=>props.wallet.balance-THEME_PRICE);
const count=computed(()=>props.wallet.owned.length);
const theme=computed(()=>props.offer.theme);
const title=computed(()=>!theme.value?t('千音藏品'):remaining.value<0?t('千音币不足'):t('兑换主题'));
const dismiss=()=>{if(!props.busy)emit('dismiss');};
onMounted(()=>dialog.value.showModal());
onBeforeUnmount(()=>dialog.value?.close());
</script>

<template>
  <dialog ref="dialog" class="rx-screen" aria-labelledby="rx-name" @keydown.stop @cancel.prevent="dismiss" @click.self="dismiss">
    <section class="rx-box" :aria-busy="busy">
      <header>
        <h3 id="rx-name">{{title}}</h3>
        <span class="rx-purse" :title="t('当前余额')"><RecitalCoin/><b>{{wallet.balance}}</b> {{t('千音币')}}</span>
      </header>
      <div v-if="theme" class="rx-cover">
        <RecitalSwatch :theme="theme"/>
        <div>
          <h3>{{t(theme.name)}}</h3>
          <p>{{t('兑换后继续')}} · {{offer.action}}</p>
          <strong><RecitalCoin/>{{THEME_PRICE}}</strong>
        </div>
      </div>
      <div v-if="theme" class="rx-sum" :class="{'rx-short':remaining<0}">
        <b>{{remaining<0?t('还需'):t('兑换后余额')}}</b>
        <b>{{Math.abs(remaining)}} {{t('千音币')}}</b>
      </div>
      <template v-if="!theme||remaining<0">
        <h4>{{t('获取千音币')}}</h4>
        <p>{{t('完整演奏一首内置或本地 MIDI，完成率达到 50% 即可领奖。')}}</p>
        <div class="rx-bands">
          <span v-for="(band,i) of BANDS" :key="band.title">{{t(band.title)}}<b><RecitalCoin/>{{BAND_BONUSES[i]}}</b></span>
        </div>
        <p>{{t('高难度自动补齐低档奖励。每首曲目最多获得 120 千音币。')}}</p>
        <p>{{t('同一首歌的不同键数与歌单共享进度，试玩与演示不计奖励。')}}</p>
      </template>
      <p v-if="theme">{{t('免费预览和试玩，应用或保存前需要兑换。')}}</p>
      <div class="rx-milestone">
        <span class="rx-stamps" aria-hidden="true">
          <Icon v-for="n in 5" :key="n" :name="n<=count?'check':'music'" :size="17" :class="{full:n<=count}"/>
        </span>
        <b>{{count>=5?t('成就达成'):t('兑换 5 套不同主题')}}</b>
        <b>{{Math.min(5,count)}} / 5</b>
      </div>
      <p v-if="issue" role="alert">{{issue}}</p>
      <footer>
        <button type="button" data-cancel-offer autofocus :disabled="busy" @click="dismiss">{{theme?t('暂不兑换'):t('关闭')}}</button>
        <button type="button" data-confirm-offer v-if="theme" :disabled="busy||remaining<0" @click="emit('redeem')">
          <Icon name="check" :size="17"/>{{t('确认兑换')}}
        </button>
      </footer>
    </section>
  </dialog>
</template>
<style scoped>
.rx-screen{
  width:min(515px,94vw);max-height:92vh;overflow:auto;margin:auto;
  padding:0;background:var(--lib-ink);color:var(--lib-cream);border:1px solid var(--lib-parchment);
  box-shadow:0 15px 96px color-mix(in srgb,var(--lib-ink) 57%,transparent);border-radius:var(--r-xl);
  scrollbar-width:thin;overscroll-behavior:contain;
}
.rx-screen::backdrop{background:color-mix(in srgb,var(--lib-ink) 68%,transparent);}
.rx-box{
  --rx-rim:color-mix(in srgb,var(--lib-iris) 26%,transparent);
  --rx-soft:color-mix(in srgb,var(--lib-cream) 79%,var(--lib-iris));
  display:grid;gap:var(--sp-3);padding:clamp(15px,2.15vw,27px);
  background:radial-gradient(ellipse at 85% 0,color-mix(in srgb,var(--lib-iris) 31%,transparent),transparent 74%);
}
.rx-box header,.rx-box footer,.rx-sum,.rx-milestone,.rx-purse,.rx-cover strong,.rx-bands b,.rx-box button,.rx-stamps{display:flex;align-items:center;gap:var(--sp-2);}
.rx-box header,.rx-sum,.rx-milestone{justify-content:space-between;}
.rx-box h3,.rx-box h4,.rx-box p{margin:0;}
.rx-box h3{font-size:var(--fs-lg);line-height:1.25;overflow-wrap:anywhere;letter-spacing:.035em;}
.rx-box h4{font-size:var(--fs-md);color:var(--lib-parchment);}
.rx-box p,.rx-milestone{font-size:var(--fs-sm);line-height:1.56;color:var(--rx-soft);}
.rx-box [role=alert]{color:var(--lib-coral);}
.rx-purse{font-size:var(--fs-sm);flex-shrink:0;}
.rx-purse b,.rx-cover strong{font-size:var(--fs-lg);font-variant-numeric:tabular-nums;}
.rx-purse svg,.rx-cover strong svg{width:24px;height:24px;}
.rx-cover{display:grid;grid-template-columns:44% minmax(0,1fr);gap:var(--sp-4);align-items:center;padding-top:12px;border-top:1px solid var(--rx-rim);}
.rx-cover div{display:grid;gap:var(--sp-1);}
.rx-cover .rc-swatch{border-radius:var(--r-md);border:1px solid var(--rx-rim);}
.rx-cover strong,.rx-sum{color:var(--lib-parchment);}
.rx-sum{padding:10px 0;border-block:1px solid var(--rx-rim);}
.rx-sum.rx-short b:last-child{color:var(--lib-coral);}
.rx-bands{display:grid;grid-template-columns:repeat(4,1fr);gap:var(--sp-2);}
.rx-bands span{display:grid;text-align:center;gap:var(--sp-1);padding:8px 3px;font-size:var(--fs-sm);border-radius:var(--r-md);background:color-mix(in srgb,var(--lib-iris) 16%,transparent);}
.rx-bands b{justify-content:center;font-size:var(--fs-md);}
.rx-bands svg{width:17px;height:17px;}
.rx-milestone{padding:8px 0;border-top:1px solid var(--rx-rim);}
.rx-stamps{gap:var(--sp-1);}
.rx-stamps svg{opacity:.38;}
.rx-stamps svg.full{opacity:1;color:var(--lib-parchment);}
.rx-box footer{justify-content:center;}
.rx-box button{appearance:none;cursor:pointer;justify-content:center;min-height:39px;flex:1;border-radius:var(--r-pill);font-size:var(--fs-md);font-weight:650;color:var(--lib-cream);background:transparent;border:1px solid var(--rx-rim);}
.rx-box button[data-confirm-offer]{background:var(--lib-cream);color:var(--lib-charcoal);}
.rx-box button:disabled{cursor:not-allowed;opacity:.52;}
.rx-box button:focus-visible,.rx-box button:hover:not(:disabled){outline:2px solid var(--lib-parchment);outline-offset:1px;}
@media(max-height:740px){.rx-box{padding:14px 20px;gap:var(--sp-2);}.rx-cover{grid-template-columns:35% 1fr;padding-top:8px;}.rx-cover .rc-swatch{max-height:75px;}}
</style>
