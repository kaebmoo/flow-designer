import { getRouteApi } from "@tanstack/react-router";
import { AlertTriangle, UserX } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { BUTTON_BASE, BUTTON_TONES } from "@/components/atlas/run-action-styles";
import { ConfirmAction, InlineError } from "@/components/atlas/run-actions";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Textarea } from "@/components/ui/textarea";
import { OVERRIDE_REASON_MAX, parseOverrideReason } from "@/lib/approval-override";
import { describeReceipt, toClientAtlasError, type ApprovalView } from "@/lib/atlas-mappers";
import { useDecideApproval } from "@/lib/atlas-mutations";
import { canSeeDestination } from "@/lib/nav-access";

const appRoute = getRouteApi("/_app");

type Decision =
  | { decision: "approve" }
  | { decision: "reject" }
  | { decision: "choose"; choice: string };

/**
 * Who decided a gate and how, as Atlas recorded it (Atlas G1). Renders nothing for a pending
 * approval, a pre-G1 decision, or an Atlas without receipts. The account ID is shown because a
 * username can be recycled; the ID is what identifies the decider.
 */
export function ApprovalReceipt({ approval }: { approval: ApprovalView }) {
  const line = describeReceipt(approval.receipt);
  if (!line) return null;
  return (
    <span className="block text-xs text-muted-foreground">
      Decided by {line}
      {approval.receipt?.id ? (
        <span className="block font-mono text-[10px] text-muted-foreground">
          account {approval.receipt.id}
        </span>
      ) : null}
    </span>
  );
}

/**
 * Approve / reject / choose for one approval, behind a confirmation, plus the admin override.
 *
 * Atlas decides eligibility (ADR 0003). `eligibility` is Atlas's own answer from
 * `eligible=me` when the caller has it: a G1 gate that is not in that list would be refused,
 * and Atlas audits every refused attempt, so the ordinary buttons are replaced by an
 * explanation instead of inviting a denial. An admin is then offered the explicit, reasoned
 * override directly. Without that answer, the same state is reached from Atlas's
 * `approval_not_eligible` refusal. The role check is UX only; Atlas re-checks every call.
 *
 * `runState` is the run's state when the caller knows it; the inbox does not, and lets Atlas
 * answer instead of fetching every run.
 */
export function ApprovalActions({
  approval,
  runState,
  unstaffed = false,
  eligibility,
  onDecided,
  fallbackFocus,
}: {
  approval: ApprovalView;
  runState?: string;
  unstaffed?: boolean;
  eligibility?: "eligible" | "not_eligible";
  onDecided?: (approval: ApprovalView) => void;
  /** Where focus goes once a decision removed the buttons (run detail); the inbox moves it itself. */
  fallbackFocus?: () => HTMLElement | null;
}) {
  const decide = useDecideApproval();
  const identity = appRoute.useLoaderData();
  const role = identity.status === "authenticated" ? identity.identity.role : undefined;
  const isAdmin = role === "admin";
  // UX only: whether this role holds `approvals.decide` at all (same rule as the navigation).
  const roleCanDecide = canSeeDestination("/approvals", role);
  const [overrideOpen, setOverrideOpen] = useState(false);
  // Remembered separately from `decide.error`, which the next attempt replaces.
  const [refused, setRefused] = useState(false);
  const errorCode = decide.error ? toClientAtlasError(decide.error).code : undefined;
  useEffect(() => {
    if (errorCode === "approval_not_eligible") setRefused(true);
  }, [errorCode]);
  // A refusal replaces the buttons that held focus, so focus moves to the explanation.
  const refusalNote = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!refused) return;
    const timer = setTimeout(() => refusalNote.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [refused]);

  if (approval.state.label !== "pending") {
    return (
      <span className="text-right">
        <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
          decided {approval.decidedAt}
        </span>
        <ApprovalReceipt approval={approval} />
      </span>
    );
  }

  // Atlas re-reads the run inside `_pending_approval_context` and refuses any decision unless
  // the run is parked at the gate, so a decision offered here would fail with its own message.
  if (runState !== undefined && runState !== "waiting_for_human") {
    return (
      <span className="text-xs text-muted-foreground">
        Atlas accepts a decision only while the run is &quot;waiting_for_human&quot;; this run is
        &quot;{runState}&quot;.
      </span>
    );
  }

  // Receipts exist only on a G1 Atlas, which is also the only one with eligibility and overrides.
  const g1 = approval.receipt !== null;
  const notEligible = g1 && (eligibility === "not_eligible" || refused);
  const canOverride = isAdmin && g1 && (notEligible || unstaffed);

  function send(decision: Decision, override?: { reason: string }) {
    decide
      .mutateAsync({
        approvalId: approval.id,
        ...decision,
        ...(override ? { override: true as const, reason: override.reason } : {}),
      })
      // `mutateAsync`, not `mutate`'s callback: the receipt must still reach the page when the
      // card unmounts first (a poll that drops the decided row lands before this resolves).
      .then((result) => onDecided?.(result.approval))
      .catch(() => {
        // The failure is rendered from `decide.error`.
      });
  }

  return (
    <div className="flex flex-col items-stretch gap-2 sm:items-end">
      {unstaffed ? (
        <p className="flex items-start gap-1.5 text-xs leading-relaxed text-warning">
          <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span>
            <span className="font-semibold">No eligible approver.</span> Atlas resolved nobody who
            may decide this gate.{" "}
            {isAdmin
              ? "As an admin you can decide it as a reasoned override, or cancel the run."
              : "An admin can decide it as a reasoned override, or the run can be cancelled."}
          </span>
        </p>
      ) : null}
      {notEligible && !unstaffed ? (
        <div
          ref={refusalNote}
          tabIndex={-1}
          // Announced only when it arrives as Atlas's refusal; on load it is just page content.
          role={refused ? "alert" : undefined}
          className="flex items-start gap-1.5 rounded border border-accent/40 bg-accent/10 px-3 py-2 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <UserX aria-hidden className="mt-0.5 size-3.5 shrink-0 text-accent" />
          <div>
            <p className="font-mono text-[10px] uppercase tracking-widest text-accent">
              Not an eligible approver
            </p>
            <p className="mt-1 text-xs leading-relaxed text-foreground">
              {roleCanDecide
                ? "Atlas assigns this gate to named people or roles, and you are not among them."
                : "Your role does not decide approvals."}
              {isAdmin
                ? " As an admin you may decide it anyway as an explicit override with a reason, which Atlas audits."
                : " Ask one of its approvers, or an admin, to decide it."}
            </p>
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2 sm:justify-end">
        {notEligible ? null : (
          <>
            {approval.choices.length > 0 ? (
              approval.choices.map((choice) => (
                <ConfirmAction
                  fallbackFocus={fallbackFocus}
                  key={choice.id}
                  label={choice.label}
                  tone="primary"
                  pending={decide.isPending}
                  title={`Take the "${choice.label}" branch?`}
                  confirmLabel={`Choose "${choice.label}"`}
                  description={
                    <p>
                      Atlas records <span className="font-mono">{choice.label}</span> as the
                      decision at <span className="font-mono">{approval.nodeKey}</span> and
                      continues the run down that branch. A gate can only be decided once, and the
                      run advances immediately.
                    </p>
                  }
                  onConfirm={() => send({ decision: "choose", choice: choice.id })}
                />
              ))
            ) : (
              <ConfirmAction
                fallbackFocus={fallbackFocus}
                label="Approve"
                tone="primary"
                pending={decide.isPending}
                title="Approve this gate and continue?"
                confirmLabel="Approve and continue"
                description={
                  <p>
                    Atlas records the approval at{" "}
                    <span className="font-mono">{approval.nodeKey}</span> and continues the run past
                    the gate. A gate can only be decided once, and the run advances immediately.
                  </p>
                }
                onConfirm={() => send({ decision: "approve" })}
              />
            )}
            <ConfirmAction
              fallbackFocus={fallbackFocus}
              label="Reject"
              pending={decide.isPending}
              title="Reject this gate and fail the run?"
              confirmLabel="Reject and fail the run"
              description={
                <>
                  <p>
                    A rejection is not a &quot;no, take the other branch&quot;. Atlas marks the
                    gate&apos;s node failed and finalizes the whole run as{" "}
                    <span className="font-mono">failed</span> with the error{" "}
                    <span className="font-mono">human approval rejected at {approval.nodeKey}</span>
                    .
                  </p>
                  <p>
                    Nothing downstream of the gate will run, and the run cannot be resumed
                    afterwards.
                  </p>
                </>
              }
              onConfirm={() => send({ decision: "reject" })}
            />
          </>
        )}
        {canOverride ? (
          <button
            type="button"
            onClick={() => {
              // The dialog starts clean: the refusal that led here is not the dialog's error.
              decide.reset();
              setOverrideOpen(true);
            }}
            className={`${BUTTON_BASE} ${BUTTON_TONES.neutral}`}
          >
            Admin override…
          </button>
        ) : null}
      </div>
      {overrideOpen || errorCode === "approval_not_eligible" ? null : (
        <InlineError error={decide.error} />
      )}
      {canOverride ? (
        <OverrideDialog
          approval={approval}
          open={overrideOpen}
          onOpenChange={setOverrideOpen}
          pending={decide.isPending}
          error={overrideOpen ? decide.error : null}
          succeeded={decide.isSuccess}
          onSubmit={send}
        />
      ) : null}
    </div>
  );
}

/**
 * The explicit, reasoned admin override (ADR 0003): pick the decision, state why, confirm.
 * The reason is checked here with Atlas's rule and again by Atlas, whose refusal
 * (`invalid_override_reason`) is shown inside the dialog as its own state.
 */
function OverrideDialog({
  approval,
  open,
  onOpenChange,
  pending,
  error,
  succeeded,
  onSubmit,
}: {
  approval: ApprovalView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pending: boolean;
  error: unknown;
  succeeded: boolean;
  onSubmit: (decision: Decision, override: { reason: string }) => void;
}) {
  const options: Array<{ value: string; label: string; decision: Decision }> = [
    ...(approval.choices.length > 0
      ? approval.choices.map((choice) => ({
          value: `choose:${choice.id}`,
          label: `Choose "${choice.label}"`,
          decision: { decision: "choose" as const, choice: choice.id },
        }))
      : [{ value: "approve", label: "Approve", decision: { decision: "approve" as const } }]),
    { value: "reject", label: "Reject (fails the run)", decision: { decision: "reject" } },
  ];
  const [selected, setSelected] = useState(options[0].value);
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  const ids = useId();
  const parsed = parseOverrideReason(reason);
  const clientError = error ? toClientAtlasError(error) : null;
  const atlasReasonRefused = clientError?.code === "invalid_override_reason";

  // Close once Atlas accepted the override; a refusal keeps the dialog and its text.
  useEffect(() => {
    if (open && succeeded && !pending) onOpenChange(false);
  }, [open, succeeded, pending, onOpenChange]);

  const choice = options.find((option) => option.value === selected) ?? options[0];

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && pending) return;
        onOpenChange(next);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Decide as an admin override?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-sm leading-relaxed text-muted-foreground">
              <p>
                You are outside the approvers Atlas assigned to{" "}
                <span className="font-mono">{approval.nodeKey}</span>. Atlas records this decision
                as an admin override and keeps your reason in its audit log. If the gate excludes
                the run&apos;s requester, Atlas refuses an override from that person too.
              </p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            if (parsed.ok) onSubmit(choice.decision, { reason: parsed.reason });
          }}
        >
          <fieldset className="space-y-2">
            <legend className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
              Decision
            </legend>
            {options.map((option) => (
              <label key={option.value} className="flex items-center gap-2 text-sm text-foreground">
                <input
                  type="radio"
                  name={`${ids}-decision`}
                  value={option.value}
                  checked={selected === option.value}
                  onChange={() => setSelected(option.value)}
                  disabled={pending}
                />
                {option.label}
              </label>
            ))}
          </fieldset>
          <div className="space-y-1">
            <label
              htmlFor={`${ids}-reason`}
              className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground"
            >
              Reason (required)
            </label>
            <Textarea
              id={`${ids}-reason`}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              onBlur={() => setTouched(true)}
              rows={3}
              disabled={pending}
              aria-invalid={touched && !parsed.ok}
              aria-describedby={`${ids}-hint ${ids}-error`}
            />
            <p id={`${ids}-hint`} className="text-xs text-muted-foreground">
              1 to {OVERRIDE_REASON_MAX} characters. Recorded in the audit log, not on the approval.
            </p>
            <div id={`${ids}-error`}>
              {touched && !parsed.ok ? (
                <p role="alert" className="text-xs text-destructive">
                  {parsed.message}
                </p>
              ) : null}
              {atlasReasonRefused ? (
                <p role="alert" className="text-xs text-destructive">
                  <span className="font-semibold">Reason refused by Atlas.</span>{" "}
                  {clientError?.message}
                </p>
              ) : null}
            </div>
          </div>
          {clientError && !atlasReasonRefused ? <InlineError error={error} /> : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Leave it alone</AlertDialogCancel>
            <button
              type="submit"
              disabled={pending}
              className={`${BUTTON_BASE} ${choice.decision.decision === "reject" ? BUTTON_TONES.danger : BUTTON_TONES.primary}`}
            >
              {pending ? "Working…" : `${choice.label} as override`}
            </button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
