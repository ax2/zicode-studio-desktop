import { useEffect, useMemo, useRef, useState } from "react";
import { emptyAccess, type ToolAccessMutation, type ToolAccessScope, type ToolAccessStore } from "./tool-access";

function isStartupConnectionError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /host runtime is disconnected|host disconnected before|workspace is not registered/i.test(message);
}

export function useToolAccess(store?: ToolAccessStore, scope?: ToolAccessScope) {
  const [state, setState] = useState(emptyAccess);
  const [loading, setLoading] = useState(Boolean(store && scope));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const [reload, setReload] = useState(0);
  const owner = useMemo(() => ({ store, scope }), [store, scope]);
  const currentOwner = useRef(owner);
  const loadedOwner = useRef<typeof owner | null>(null);
  currentOwner.current = owner;
  // biome-ignore lint/correctness/useExhaustiveDependencies: reload is an explicit retry generation after a failed read.
  useEffect(() => {
    let current = true;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    loadedOwner.current = null;
    setPending(false);
    setState(emptyAccess());
    setError(false);
    if (!store || !scope) { setLoading(false); return; }
    setLoading(true);
    const read = (attempt: number) => {
      void store.read(scope).then(value => {
        if (!current) return;
        loadedOwner.current = owner;
        setState(value);
        setLoading(false);
      }).catch(reason => {
        if (!current) return;
        if (attempt < 2 && isStartupConnectionError(reason)) {
          retryTimer = setTimeout(() => { retryTimer = undefined; if (current) read(attempt + 1); }, attempt === 0 ? 250 : 1000);
          return;
        }
        setError(true);
        setLoading(false);
      });
    };
    read(0);
    return () => { current = false; if (retryTimer) clearTimeout(retryTimer); };
  }, [store, scope, owner, reload]);

  const mutate = async (mutation: ToolAccessMutation, onUnavailableChanged?: () => void) => {
    if (!store || !scope || loading || pending) return;
    setPending(true);
    try {
      const value = await store.mutate(scope, mutation);
      if (currentOwner.current !== owner) return;
      setState(value);
      setError(false);
      return value;
    } catch (reason) {
      if (currentOwner.current === owner) {
        const message = reason instanceof Error ? reason.message : String(reason);
        if (mutation.kind === "favoriteRemoveUnavailable" && message === "tool_access_changed") {
          onUnavailableChanged?.();
          setReload(value => value + 1);
        } else {
          setError(true);
        }
      }
    } finally {
      if (currentOwner.current === owner) setPending(false);
    }
  };
  return { state, loading, pending, error, mutate, isCurrent: loadedOwner.current === owner,
    retry: () => setReload(value => value + 1) };
}
