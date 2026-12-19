import { useCallback, useState } from 'react';
import { apiJson } from '../lib/firebase';

export function useApi<T = any>(path: string, options?: RequestInit) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const d = await apiJson<T>(path, options);
      setData(d);
    } catch (e: any) {
      setError(e?.message || 'Request failed');
    } finally {
      setLoading(false);
    }
  }, [path]);

  return { data, loading, error, run, setData };
}