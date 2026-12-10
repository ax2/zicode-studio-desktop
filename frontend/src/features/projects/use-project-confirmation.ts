import { useLayoutEffect, useRef } from "react";

export function useProjectConfirmation(scope: object) {
  const activeScope = useRef<object | null>(null);
  const pendingScope = useRef<object | null>(null);
  useLayoutEffect(() => {
    activeScope.current = scope;
    return () => {
      activeScope.current = null;
    };
  }, [scope]);

  return async (
    trigger: HTMLButtonElement,
    message: string,
    perform: (isCurrent: () => boolean) => Promise<void>,
  ) => {
    const isCurrent = () => activeScope.current === scope;
    if (!isCurrent() || pendingScope.current === scope) return;
    pendingScope.current = scope;
    try {
      let accepted: boolean;
      try {
        // The desktop dialog returns a Promise, while ordinary browsers return a boolean.
        accepted = await window.confirm(message);
      } catch {
        return;
      }
      if (
        accepted === true &&
        isCurrent() &&
        trigger.isConnected &&
        !trigger.matches(":disabled") &&
        !trigger.closest("[hidden], .plugin-surface-hidden")
      ) {
        await perform(isCurrent);
      }
    } finally {
      if (pendingScope.current === scope) pendingScope.current = null;
    }
  };
}
