import { cloneElement, useId, type ReactElement } from "react";

/**
 * Carries a control's explanation to every user, not just a mouse (WCAG 2.1 AA, CLAUDE.md).
 *
 * A disabled button never receives a hover (`disabled:pointer-events-none` in
 * `src/components/ui/button.tsx`), so a `title` on it can never be rendered. The wrapper still
 * receives the pointer, so its `title` keeps the reason available on hover, but a `title` is
 * invisible to keyboard and screen-reader users. So the reason is also rendered as an sr-only
 * node wired to the control with `aria-describedby`, which stays in the accessibility tree (and
 * is read in a screen reader's browse mode) even when the control is disabled.
 *
 * `className` replaces the wrapper's `inline-flex`, for a control that must keep stretching
 * inside its layout.
 */
export function ControlReason({
  reason,
  children,
  className = "inline-flex",
}: {
  reason: string | null | undefined;
  children: ReactElement<{ "aria-describedby"?: string }>;
  className?: string;
}) {
  const reasonId = useId();
  if (!reason) {
    return <span className={className}>{children}</span>;
  }
  return (
    <span className={className} title={reason}>
      {cloneElement(children, { "aria-describedby": reasonId })}
      <span id={reasonId} className="sr-only">
        {reason}
      </span>
    </span>
  );
}
