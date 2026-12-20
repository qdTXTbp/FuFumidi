import { defineStore } from 'pinia';
import { ref } from 'vue';
import { useUpdateGuard } from '../core/updateGuard';

// A prepared package belongs to the renderer document, not the current resource tab.
// Keep it in memory only. A document reload releases the main-process token.
export const usePluginInstallStore = defineStore('pluginInstall', () => {
  const busySlug = ref('');
  const downloadSlug = ref('');
  const installError = ref('');
  const confirm = ref<any>(null);
  const installed = ref(0);
  useUpdateGuard(() => busySlug.value || confirm.value ? 'PLUGIN_ACTIVE' : null);
  return { busySlug, downloadSlug, installError, confirm, installed };
});
