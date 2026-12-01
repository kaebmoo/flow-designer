# Approver inbox plan (governance-proof U1)

Status: implemented 2026-12-01 on `feat/u1-approver-inbox`; owner confirmed the gate the same day. Definition of Done: Atlas
`docs/plans/governance-proof-plan.md` §5 row U1 and ADR 0003, verified against Atlas `5cdb931`
(on Atlas `main` as `a57ebe0`, #64).

## Goal

A person whose job is to review — an Atlas `approver` with only `read` and `approvals.decide` —
can sign in, see the gates waiting on them, open what is under review, and decide, on a phone.
Atlas stays the only authority: it decides who is eligible, and the UI only asks.

## Scope

1. **Role.** `approver` joins `ATLAS_ROLES` and the role labels, so `atlasLogin`, `/api/me` and
   the user list accept it. The Users page offers it as a side effect, because its role select
   and `createUserFn` read the same list. Navigation shows **Approvals** to the roles that hold
   `approvals.decide` (admin, operator, approver). This is UX only.
2. **Inbox route `/approvals`.**
   - Lists `GET /api/approvals?state=pending&eligible=me`, newest first, as cards that work at
     380 px.
   - Each card shows the gate label and reason, node, run link, age and reminder level, with
     approve, reject or choose behind a confirmation.
   - Loading, empty, error and forbidden states are explicit.
   - After a decision the card shows Atlas's receipt (who decided and how).
3. **Run detail.**
   - Decision receipts appear on decided gates: the decision-time username and method, with
     the deciding account ID (`decided_by`) beside them, because a username can be recycled.
   - A trigger-started run shows its trigger and the trigger's creator.
   - A pending gate that Atlas recorded as unstaffed (`approval_unstaffed` run event) says **No
     eligible approver**.
   - Run detail asks Atlas `eligible=me` for the run's pending gates. A G1 gate missing from
     that answer shows **Not an eligible approver** instead of buttons Atlas would refuse, since
     Atlas audits every refused attempt. An admin is offered **Admin override…** there directly;
     it needs an explicit choice and a mandatory reason. A refusal of an ordinary decision
     (`approval_not_eligible`) reaches the same state when that answer is not loaded yet. The
     answer is keyed by the pending gate IDs it covers. A gate that appears later, for example
     after someone else decides the one before it, is unknown until Atlas answers for it, and
     is never judged by a list fetched before it existed.
   - `403 approval_not_eligible` and `400 invalid_override_reason` render as distinct states.
4. **Transport.**
   - `listApprovalsFn` accepts `eligible: "me"` only.
   - `decideApprovalFn` accepts `override: true` with a reason trimmed to 1–500 code points. Atlas
     re-checks it.
   - One bounded server function scans a run's events for `approval_unstaffed`.

## Capability rule (pre-G1 Atlas)

No version flag exists. Two observations select the G1 path:

- **The filter is always sent.** Atlas before G1 ignores the unknown `eligible` query key; its
  handler reads only `limit`, `state` and `run_id`. So the same request lists every pending
  approval there, which is the pre-G1 behavior the plan asks for.
- **Receipts appear only on G1 rows.** A G1 Approval always carries a `decided_via` key, null
  included. A row without that key is pre-G1, so the receipt, the unstaffed lookup and the
  override control stay hidden.

## Decisions (UI-only, smallest consistent choice)

- **Admins see only their own eligible gates in the inbox.** `eligible=me` excludes gates an
  admin can reach only by override. Run detail is where an admin finds those, so the inbox does
  not grow an "everything pending" mode.
- **No run-state pre-check in the inbox.** The inbox does not pre-check run state. A pending
  approval whose run is not parked comes back with Atlas's refusal, shown inline. Fetching every
  run to pre-check would cost a request per card.
- **The unstaffed scan is bounded.** It reads at most 5 pages of 1,000 events from the start of
  the run's history, says when history was longer, and says when the scan failed. The "Not an
  eligible approver" state and the override do not depend on it, because `eligible=me` already
  excludes an unstaffed gate. The scan only adds the **No eligible approver** label.
- **The landing page stays `/dashboard`.** That page is readable by every role, and its
  pending-approvals count links to `/approvals`.

## Tests

- **Unit:** receipt and capability mapping, run trigger mapping, approver in the role guard and
  navigation, the override-reason rule.
- **Contract (against Atlas `5cdb931`):**
  - The approver can sign in and `/api/me` accepts the role.
  - `eligible=me` lists a restricted gate for its member and not for an operator.
  - An out-of-set operator gets `approval_not_eligible`.
  - An admin override without a reason gets `invalid_override_reason`. With a reason it is
    recorded as `admin_override`.
  - A member decision is recorded as `eligible`.
  - A trigger-started run carries the creator receipt.
  - An unstaffed gate is found by the event scan.
- **E2E:** one Playwright spec at a 380 px viewport, in which an approver signs in, opens
  `/approvals` and approves through the confirmation.
