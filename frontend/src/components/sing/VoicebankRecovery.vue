<script setup lang="ts">
import { ref } from 'vue';
import { t } from '../../core/i18n.js';
import { useSingerStore } from '../../stores/singer';

defineProps<{ disabled: boolean }>();
defineEmits<{ manage: [] }>();
const store = useSingerStore();
const pending = ref(false);
const error = ref('');

function choose(key: string, event: Event) {
  const select = event.target as HTMLSelectElement;
  void repair(key, select.value);
  select.value = '';
}

async function repair(key: string, dir?: string) {
  const original = store.missingBanks.find(group => group.key === key)?.tracks.slice();
  if (pending.value || !original?.length) return;
  pending.value = true;
  error.value = '';
  try {
    const path = dir || await window.fuBridge?.pickDirectory();
    if (path) error.value = await store.relinkBank(key, path, original);
  } catch {
    error.value = t('声库检查失败，请刷新重试');
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <section v-if="store.missingBanks.length || store.bankLoadError" class="bank-recovery small" data-guide="sing-bank-recovery">
    <header>
      <strong>{{ store.missingBanks.length ? t('待关联声库') : t('声库检查失败，请刷新重试') }}</strong>
      <button class="btn sm" :disabled="pending || store.banksLoading" @click="error = ''; store.loadBanks()">{{ t('刷新声库列表') }}</button>
      <button class="btn sm" @click="$emit('manage')">{{ t('声库') }}</button>
    </header>
    <p v-if="store.bankLoadError" class="warn">{{ store.bankLoadError }}</p>
    <p v-if="error" role="alert" class="warn">{{ error }}</p>
    <article v-for="group in store.missingBanks" :key="group.key">
      <div class="info">
        <b>{{ group.name }} · {{ group.engine === 'utau' ? 'UTAU' : 'DiffSinger' }}</b>
        <span>{{ group.tracks.map(track => track.name).join(' / ') }}</span>
        <span v-if="group.status === 'mismatch'" class="warn">{{ t('声库与声部的合成引擎不匹配') }}</span>
        <span v-if="group.dir" class="hint">{{ group.dir }}</span>
      </div>
      <div class="choices">
        <select v-if="group.choices.length" class="select-input" :aria-label="t('选择同名声库')"
                :disabled="disabled || pending || store.banksLoading"
                @change="choose(group.key, $event)">
          <option disabled value="" selected>{{ t('选择同名声库') }} ({{ group.choices.length }})</option>
          <option v-for="bank in group.choices" :key="bank.dir" :value="bank.dir">{{ bank.name }} · {{ bank.dir }}</option>
        </select>
        <button class="btn sm" data-guide="sing-bank-folder" :disabled="disabled || pending"
                @click="repair(group.key)">{{ t('重新关联声库') }}</button>
      </div>
    </article>
  </section>
</template>

<style scoped>
.bank-recovery {
  flex: none; max-height: 28vh; overflow: auto; padding: var(--sp-2) var(--sp-3);
  background: var(--surface-soft); border: 1px solid var(--border);
  border-radius: var(--r-md); color: var(--ink); overflow-wrap: anywhere;
}
header, article, .choices { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); }
header strong, .info { flex: 1 1 180px; min-width: 0; }
article { margin-top: var(--sp-2); padding-top: var(--sp-2); border-top: 1px solid var(--border); }
.info { display: grid; gap: var(--sp-1); }
.choices { max-width: 100%; }
select { width: 14em; max-width: 100%; }
</style>
