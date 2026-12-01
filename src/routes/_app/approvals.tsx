import { useQuery } from "@tanstack/react-query";
import { createFileRoute, getRouteApi, Link } from "@tanstack/react-router";
import { BellRing, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ApprovalActions, ApprovalReceipt } from "@/components/atlas/approval-actions";
import { EmptyHint, PageHeader, StatusPill } from "@/components/atlas/page";
import { AtlasErrorState, LoadingState } from "@/components/atlas/states";
import { describeAge } from "@/lib/atlas-dates";
import { toClientAtlasError, type ApprovalView } from "@/lib/atlas-mappers";
import { approvalsQuery } from "@/lib/atlas-queries";
import { canSeeDestination } from "@/lib/nav-access";

const appRoute = getRouteApi("/_app");

/**
 * How many pending gates one inbox load asks for. Atlas sorts newest first and filters before
 * the limit, so reaching it hides the oldest — the most overdue — and the page says so.
 */
const INBOX_LIMIT = 100;

/** A waiting gate is time-sensitive, so the inbox refreshes on its own while open. */
const INBOX_POLL_MS = 15_000;

/**
 * The approver inbox (governance-proof U1): pending gates the signed-in account may decide,
 * newest first, laid out for a phone first.
 *
 * Atlas does the filtering — `eligible=me` keeps restricted gates whose saved eligible set holds
 * this account, plus legacy gates for any decider. An Atlas before G1 ignores that key and lists
 * every pending approval, which is what this page then shows, and says so. Nothing here decides
 * who may act: a decision Atlas refuses comes back as itself.
 */
export const Route = createFileRoute("/_app/approvals")({
  component: ApprovalsPage,
  head: () => ({ meta: [{ title: "Approvals · Atlas Control" }] }),
});

function ApprovalsPage() {
  const identity = appRoute.useLoaderData();
  const role = identity.status === "authenticated" ? identity.identity.role : null;
  const roleText = identity.status === "authenticated" ? identity.identity.roleLabel : "unknown";
  // UX only: the roles holding `approvals.decide`, as the navigation offers them. Atlas checks every call.
  const canDecide = canSeeDestination("/approvals", role ?? undefined);

  const approvals = useQuery({
    ...approvalsQuery({ limit: INBOX_LIMIT, state: "pending", eligible: "me" }),
    enabled: canDecide,
    refetchInterval: INBOX_POLL_MS,
  });
  const [decided, setDecided] = useState<DecidedEntry[]>([]);

  const rows = approvals.data ?? [];
  // A G1 Atlas sends receipt keys on every row; their absence means the filter was ignored.
  const preAssignment = rows.length > 0 && rows.some((row) => row.receipt === null);

  return (
    <>
      <PageHeader
        title="Approvals"
        subtitle="Human gates waiting for your decision, newest first."
      />
      <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
        {!canDecide ? (
          <EmptyHint>
            Your role ({roleText}) cannot decide approvals. Admins, operators and approvers decide
            gates; you can still read every run, including its approvals, from{" "}
            <Link to="/runs" className="text-primary underline underline-offset-2">
              Runs
            </Link>
            .
          </EmptyHint>
        ) : (
          <>
            <RecentDecisions decided={decided} />
            {approvals.isPending ? (
              <LoadingState label="Loading approvals" />
            ) : approvals.isError ? (
              <AtlasErrorState
                error={toClientAtlasError(approvals.error)}
                onRetry={() => void approvals.refetch()}
              />
            ) : rows.length === 0 ? (
              <EmptyHint>
                Nothing is waiting for you. New gates appear here as runs reach them.
              </EmptyHint>
            ) : (
              <>
                {preAssignment ? (
                  <p className="mb-4 rounded-lg border border-border bg-card px-4 py-3 text-xs leading-relaxed text-muted-foreground">
                    This Atlas does not assign gates to approvers, so every pending approval is
                    listed and any admin or operator may decide it.
                  </p>
                ) : null}
                <ul className="space-y-3" aria-label="Pending approvals">
                  {rows.map((approval) => (
                    <ApprovalCard
                      key={approval.id}
                      approval={approval}
                      onDecided={(result) =>
                        setDecided((prev) =>
                          [
                            { approval: result, choices: approval.choices },
                            ...prev.filter((entry) => entry.approval.id !== result.id),
                          ].slice(0, 5),
                        )
                      }
                    />
                  ))}
                </ul>
                {rows.length >= INBOX_LIMIT ? (
                  <p className="mt-3 text-xs text-muted-foreground">
                    Showing the newest {INBOX_LIMIT} pending gates; older ones, which have waited
                    longest, are not loaded. Decide some, or find older parked runs on{" "}
                    <Link to="/runs" className="text-primary underline underline-offset-2">
                      Runs
                    </Link>
                    .
                  </p>
                ) : null}
              </>
            )}
          </>
        )}
      </div>
    </>
  );
}

function ApprovalCard({
  approval,
  onDecided,
}: {
  approval: ApprovalView;
  onDecided: (approval: ApprovalView) => void;
}) {
  return (
    <li className="rounded-lg border border-border bg-card px-4 py-4">
      <div className="flex items-start gap-2">
        <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-accent" />
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-medium text-foreground">
            {approval.label || approval.nodeKey}
          </h2>
          {approval.reason ? (
            <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
              {approval.reason}
            </p>
          ) : null}
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            <dt className="text-muted-foreground">Gate</dt>
            <dd className="truncate font-mono text-foreground">{approval.nodeKey}</dd>
            <dt className="text-muted-foreground">Run</dt>
            <dd className="truncate">
              <Link
                to="/runs/$id"
                params={{ id: approval.runId }}
                className="font-mono text-primary underline underline-offset-2"
              >
                {approval.runId}
              </Link>
            </dd>
            <dt className="text-muted-foreground">Waiting</dt>
            <dd className="text-foreground">
              <time dateTime={approval.createdAtIso} title={approval.createdAt}>
                {describeAge(approval.createdAtIso)}
              </time>
            </dd>
            {approval.overdueLevel > 0 ? (
              <>
                <dt className="text-muted-foreground">Reminder</dt>
                <dd className="flex items-center gap-1 text-foreground">
                  <BellRing aria-hidden className="size-3 shrink-0" />
                  {approval.overdueLevel === 1
                    ? "Overdue reminder sent"
                    : `Escalated to level ${approval.overdueLevel}`}
                </dd>
              </>
            ) : null}
          </dl>
          <p className="mt-2 text-xs">
            <Link
              to="/runs/$id"
              params={{ id: approval.runId }}
              className="text-primary underline underline-offset-2"
            >
              Review the run and its artifacts
            </Link>
          </p>
        </div>
      </div>
      <div className="mt-3 border-t border-border pt-3">
        {/* Listed by `eligible=me`, so Atlas already says this caller may decide it. */}
        <ApprovalActions approval={approval} eligibility="eligible" onDecided={onDecided} />
      </div>
    </li>
  );
}

interface DecidedEntry {
  approval: ApprovalView;
  /** The gate's choices from the card, to label the selected branch (the decision response may omit them). */
  choices: ApprovalView["choices"];
}

/**
 * The decisions just taken here, with Atlas's receipt, so a card vanishing is never the only
 * signal. The live region stays mounted while empty so the first decision is announced, and
 * focus moves to the newest entry because the control that had it unmounted with its card.
 */
function RecentDecisions({ decided }: { decided: DecidedEntry[] }) {
  const newest = useRef<HTMLDivElement | null>(null);
  const newestId = decided[0]?.approval.id;
  useEffect(() => {
    if (!newestId) return;
    // Deferred a tick, as in `useReturnFocus`: the confirmation dialog's focus scope is still
    // closing and would reclaim a synchronous focus().
    const timer = setTimeout(() => newest.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [newestId]);

  // The live region stays mounted while empty so the first decision is announced; the labelled
  // region inside it exists only once there is something in it.
  return (
    <div aria-live="polite">
      {decided.length > 0 ? (
        <section aria-label="Decided just now" className="mb-6 space-y-2">
          {decided.map(({ approval, choices }, index) => (
            <div
              key={approval.id}
              ref={index === 0 ? newest : undefined}
              tabIndex={index === 0 ? -1 : undefined}
              className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-border bg-card px-4 py-3 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <div className="min-w-0">
                <p className="text-sm text-foreground">
                  {approval.label || approval.nodeKey}
                  {approval.selectedChoice ? (
                    <span className="text-muted-foreground">
                      {" "}
                      →{" "}
                      {choices.find((choice) => choice.id === approval.selectedChoice)?.label ??
                        approval.selectedChoice}
                    </span>
                  ) : null}
                </p>
                <ApprovalReceipt approval={approval} />
              </div>
              <StatusPill tone={approval.state.tone}>{approval.state.label}</StatusPill>
            </div>
          ))}
        </section>
      ) : null}
    </div>
  );
}
