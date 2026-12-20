import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue';
import { isDesktop } from '../api';
import { useSingerStore } from '../stores/singer';
import { useTasksStore } from '../stores/tasks';
import { createIdleRenderQueue } from './sing_idle.js';

const preference = 'fufumidi_sing_idle_render';

export function useIdleRender(paused: () => boolean) {
  const store = useSingerStore();
  const tasks = useTasksStore();
  const enabled = ref(true);
  try { enabled.value = localStorage.getItem(preference) !== '0'; } catch { /* private storage */ }
  const active = ref(false);
  const visible = ref(false);
  const phase = ref('idle');
  const error = ref('');

  const jobs = computed(() => {
    const tracks = new Map(store.renderableTracks.filter(track => !track.muted &&
      (track.engine === 'utau' || track.engine === 'diffsinger')).map(track => [track.id, track]));
    // Never start a first render. Only the local singing engines can refresh
    // an existing preview, through the same cache and A/B path as manual render.
    return store.staleRenderJobs.filter(job => tracks.has(job.id)).map(job => ({
      ...job, track: tracks.get(job.id), project: store.renderByTrack, take: store.renderByTrack[job.id],
    }));
  });

  const read = () => ({
    enabled: isDesktop && enabled.value && active.value && visible.value,
    paused: store.abWhich === 'A' || paused(),
    busy: store.busy || tasks.runningCount > 0,
    jobs: jobs.value,
  });
  const queue = createIdleRenderQueue({
    read,
    render: (id: string, accept: () => boolean) => store.renderTrack(id, { accept }),
    publish: (state: string, message: string) => { phase.value = state; error.value = message; },
  });
  watch(read, queue.update);
  watch(enabled, value => {
    try { localStorage.setItem(preference, value ? '1' : '0'); } catch { /* use this session only */ }
    queue.update();
  }, { flush: 'sync' });

  function visibility() {
    visible.value = !document.hidden;
    queue.update();
  }
  onMounted(() => {
    active.value = true;
    document.addEventListener('visibilitychange', visibility);
    visibility();
  });
  onActivated(() => { active.value = true; });
  onDeactivated(() => { active.value = false; queue.update(); });
  onBeforeUnmount(() => {
    queue.dispose();
    document.removeEventListener('visibilitychange', visibility);
  });
  return { enabled, phase, error, retry: queue.retry };
}
