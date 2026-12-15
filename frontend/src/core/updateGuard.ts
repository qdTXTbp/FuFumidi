import { onScopeDispose } from 'vue';

type Blocker = 'PLUGIN_ACTIVE' | 'RECORDING' | 'WORK_ACTIVE' | 'UNSAVED' | 'CHECK_FAILED';
const checks = new Set<() => Blocker | null>();
let writes = 0;

// KeepAlive views may continue recording or rendering in the background.
export function useUpdateGuard(check: () => Blocker | null) {
  checks.add(check);
  onScopeDispose(() => checks.delete(check));
}

export async function protectWrite<T>(operation: () => Promise<T>): Promise<T> {
  writes++;
  try { return await operation(); }
  finally { writes--; }
}

export function updateBlocker(): Blocker | null {
  if (writes) return 'WORK_ACTIVE';
  try {
    for (const check of checks) {
      const reason = check();
      if (reason) return reason;
    }
    return null;
  } catch {
    return 'CHECK_FAILED';
  }
}
