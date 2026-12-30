import { useEffect, useState } from 'react';
import { api } from './api';

/** data بتفضل معروضة وقت التحديث، وبتتشال لو الرابط نفسه اتغير عشان منعرضش أرقام فترة تانية. */
export function useApi<T>(path: string | null, version = 0) {
  const [state, setState] = useState<{ path: string | null; data: T | null; error: string }>({ path: null, data: null, error: '' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    api<T>(path, { signal: controller.signal })
      .then((data) => setState({ path, data, error: '' }))
      .catch((err: Error) => {
        if (controller.signal.aborted) return;
        setState((prev) => ({ path, data: prev.path === path ? prev.data : null, error: err.message }));
      });
    return () => controller.abort();
  }, [path, version, attempt]);

  const loading = state.path !== path;
  const current = loading ? { data: null, error: '' } : state;
  return { loading, data: current.data, error: current.error, retry: () => setAttempt((n) => n + 1) };
}
