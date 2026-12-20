import { useCallback, useEffect, useRef, useState } from 'react';
import { asError, deleteResource, fetchResources, saveResource, type ApiError } from './api';
import { applyDemoChange, demoData } from './demo';
import type { Change, Collection, Collections } from './resources';

const empty: Collections = { workloads: [], publications: [] };

export function useResources(demo: boolean, autoRefresh: boolean) {
  const [data, setData] = useState(() => demo ? demoData() : empty);
  const [loading, setLoading] = useState(!demo);
  const [issue, setIssue] = useState<ApiError>();
  const [loaded, setLoaded] = useState(demo);
  const version = useRef(0);
  const pending = useRef(false);

  const refresh = useCallback(async (silent = false) => {
    if (demo) return;
    const current = ++version.current;
    pending.current = true;
    if (!silent) setLoading(true);
    try {
      const result = await fetchResources();
      if (current !== version.current) return;
      setData(result);
      setLoaded(true);
      setIssue(undefined);
    } catch (error) {
      // Keep the last complete pair of lists. Never mix generations or modes.
      if (current === version.current) setIssue(asError(error));
    } finally {
      if (current === version.current) {
        pending.current = false;
        setLoading(false);
      }
    }
  }, [demo]);

  useEffect(() => {
    void refresh();
    return () => { version.current++; };
  }, [refresh]);

  useEffect(() => {
    if (demo || !autoRefresh) return;
    const timer = window.setInterval(() => {
      if (!pending.current) void refresh(true);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [demo, autoRefresh, refresh]);

  async function save(change: Change) {
    if (demo) setData(applyDemoChange(data, change));
    else {
      await saveResource(change);
      void refresh(true);
    }
  }

  async function remove(collection: Collection, name: string) {
    if (demo) {
      setData({ ...data, [collection]: data[collection].filter(item => item.metadata.name !== name) });
      return true;
    }
    const deleted = await deleteResource(collection, name);
    void refresh(true);
    return deleted;
  }

  return { ...data, loading, loaded, issue, refresh, save, remove };
}
