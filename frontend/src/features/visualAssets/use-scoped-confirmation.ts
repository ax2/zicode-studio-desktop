import { useLayoutEffect, useRef, useState } from "react";

// A desktop dialog can outlive the selection or workspace that opened it.
export function useScopedConfirmation(scope: object) {
  const current = useRef<object | null>(null);
  const [pending, setPending] = useState(false);

  useLayoutEffect(() => {
    current.current = scope;
    setPending(false);
    return () => { current.current = null; };
  }, [scope]);

  async function confirm(message: string, onConfirmed: () => void) {
    if (current.current !== scope) return;
    const ticket = {};
    current.current = ticket;
    setPending(true);
    let accepted = false;
    try {
      accepted = await window.confirm(message);
    } catch {
      // A failed dialog leaves the action available for retry.
    }
    if (current.current !== ticket) return;
    current.current = scope;
    setPending(false);
    if (accepted) onConfirmed();
  }

  return { pending, confirm };
}
