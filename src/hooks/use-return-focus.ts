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
 * `fallback` takes over when the opener has left the page or become disabled (the row button of
 * a deleted trigger, a Cancel button once the run is cancelled), so focus still lands somewhere a
 * keyboard user can continue. It applies only while nothing else holds focus: a page that moved
 * focus on purpose after the action (the approver inbox does) keeps it.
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
    setTimeout(() => {
      returnFocusTarget(element, fallback ?? null, document.activeElement, document.body)?.focus();
    }, 0);
  }, []);
  return { capture, restore };
}

/** The subset of an element `returnFocusTarget` reads, so the rule is testable without a DOM. */
interface Focusable {
  isConnected: boolean;
  matches(selector: string): boolean;
}

/**
 * Where focus goes when a dialog closes: the opener while it is still on the page and enabled;
 * otherwise the fallback, but only while nothing else holds focus (`active` is the body or
 * nothing), so a page that moved focus on purpose keeps it.
 */
export function returnFocusTarget<T extends Focusable>(
  opener: T | null,
  fallback: T | null,
  active: unknown,
  body: unknown,
): T | null {
  if (opener?.isConnected && !opener.matches(":disabled")) return opener;
  return fallback && (active === null || active === body) ? fallback : null;
}
