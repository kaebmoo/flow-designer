import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useReturnFocus } from "@/hooks/use-return-focus";
import { describeAtlasError, toClientAtlasError } from "@/lib/atlas-mappers";

import { ControlReason } from "./control-reason";
import { BUTTON_BASE, BUTTON_TONES, errorTone, type ButtonTone } from "./run-action-styles";

/**
 * Buttons, confirmations and inline errors shared by the run detail page and the approver inbox,
 * so a decision looks and behaves the same wherever it is taken.
 */

/**
 * Any mutation failure, rendered where the operator pressed the control.
 *
 * It goes through the same `describeAtlasError` as `SectionError` rather than printing the raw
 * message: Atlas answers an RBAC denial with the body `{"error": "forbidden"}`
 * (`atlas/app.py:241`), so the raw message of a denied Pause/Approve/Retry is the single
 * lowercase word "forbidden" — which, in a destructive box, reads as if Atlas rejected the
 * request rather than the operator's role.
 */
export function InlineError({ error }: { error: unknown }) {
  if (!error) return null;
  const clientError = toClientAtlasError(error);
  const { title, description } = describeAtlasError(clientError);

  return (
    <div role="alert" className={`mt-3 rounded border px-3 py-2 ${errorTone(clientError.kind)}`}>
      <p className="font-mono text-[10px] uppercase tracking-widest">{title}</p>
      <p className="mt-1 text-xs leading-relaxed text-foreground">{description}</p>
    </div>
  );
}

export function ActionButton({
  label,
  icon,
  tone = "neutral",
  blocked = null,
  pending = false,
  onClick,
}: {
  label: string;
  icon?: ReactNode;
  tone?: ButtonTone;
  blocked?: string | null;
  pending?: boolean;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <ControlReason reason={blocked} className="inline-flex *:flex-1">
      <button
        type="button"
        disabled={blocked !== null || pending}
        onClick={onClick}
        className={`${BUTTON_BASE} ${BUTTON_TONES[tone]}`}
      >
        {icon && !pending ? <span className="[&_svg]:size-3.5">{icon}</span> : null}
        {pending ? "Working" : label}
      </button>
    </ControlReason>
  );
}

/** The same button, behind an alert dialog. Used for every irreversible action on this page. */
export function ConfirmAction({
  label,
  tone = "danger",
  blocked = null,
  pending = false,
  title,
  confirmLabel,
  description,
  onConfirm,
  fallbackFocus,
}: {
  label: string;
  tone?: ButtonTone;
  blocked?: string | null;
  pending?: boolean;
  title: string;
  confirmLabel: string;
  description: ReactNode;
  onConfirm: () => void;
  /** Where focus goes when the action removed or disabled this button (see `useReturnFocus`). */
  fallbackFocus?: () => HTMLElement | null;
}) {
  const [open, setOpen] = useState(false);
  // No AlertDialogTrigger, so Radix has nothing to return focus to: hand it back to the button.
  const { capture, restore } = useReturnFocus();

  /**
   * The dialog stays open until the mutation settles (Phase 6). Closing on click made the
   * confirmation optimistic: Atlas could still refuse, and the operator had already been
   * shown a closed dialog that read as "done". Now confirm disables both buttons, blocks
   * Escape/overlay dismissal while in flight, and closes only when the request settles — a
   * refusal lands in the section's error slot with the dialog gone but the page state
   * honest. The `wasPending` ref closes it on the transition, not on mount.
   */
  const wasPending = useRef(false);
  useEffect(() => {
    if (wasPending.current && !pending) setOpen(false);
    wasPending.current = pending;
  }, [pending]);

  return (
    <>
      <ActionButton
        label={label}
        tone={tone}
        blocked={blocked}
        pending={pending}
        onClick={(event) => {
          capture(event.currentTarget);
          setOpen(true);
        }}
      />
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (!next && pending) return;
          setOpen(next);
        }}
      >
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            restore(fallbackFocus?.() ?? null);
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3 text-sm leading-relaxed text-muted-foreground">
                {description}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Leave it alone</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              className={
                tone === "danger"
                  ? "bg-destructive-solid text-destructive-foreground hover:bg-destructive-solid/90"
                  : undefined
              }
              onClick={(event) => {
                event.preventDefault();
                onConfirm();
              }}
            >
              {pending ? "Working…" : confirmLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
