import { useCallback, useRef } from "react";

/**
 * Hands focus back to the control that opened a dialog (WCAG 2.4.3).
 *
 * Needed by any Radix dialog opened without a `DialogTrigger`: on close Radix focuses its
 * trigger ref, which is then null, so focus falls to `<body>` whether the dialog stays mounted
 * or not. Call `capture(event.currentTarget)` in the opener's click handler, and `restore()`
 * from the dialog content's `onCloseAutoFocus` (after `event.preventDefault()`) or its close
 * handler.
 *
 * `fallback` takes over when the opener has left the page, for example the row button of a
 * trigger that was just deleted, so focus still lands somewhere a keyboard user can continue.
 */
export function useReturnFocus() {
  const ref = useRef<HTMLElement | null>(null);
  const capture = useCallback((element: HTMLElement) => {
    ref.current = element;
  }, []);
  const restore = useCallback((fallback?: HTMLElement | null) => {
    const element = ref.current;
    ref.current = null;
    if (!element && !fallback) return;
    // Deferred one tick: at close time Radix's focus scope can still be mounted and would
    // immediately reclaim a synchronous focus() call; after it lets go the restore sticks.
    setTimeout(() => (element?.isConnected ? element : fallback)?.focus(), 0);
  }, []);
  return { capture, restore };
}
