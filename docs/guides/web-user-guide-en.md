# flow-designer Web User Guide

flow-designer is the full operator frontend for Atlas Control Plane. It talks
only to Atlas's REST/SSE API — it holds no domain state of its own — and adds
the workflow-authoring, approval, trigger, delivery, and cross-run reporting
surfaces that Atlas's own
[embedded ops console](https://github.com/kaebmoo/atlas-control-plane/blob/main/docs/guides/web-user-guide-en.md)
deliberately leaves out.

> Atlas is still the control plane and the only source of truth; flow-designer
> owns presentation only. Every action shown here ultimately calls an Atlas
> endpoint, and Atlas enforces every permission again server-side — a role
> label in this UI is a display hint, not the real gate.

## Atlas's console vs. flow-designer

Both frontends stay in use; they cover different ground.

| Capability                                                           | Atlas's embedded console                                 | flow-designer                                                                                          |
| -------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Fleet: workers & workspaces                                          | Yes                                                      | Yes (two separate pages)                                                                               |
| Live per-job stream, tool-call timeline, raw events, collected files | Yes, all four                                            | Live events inline on a run's active job and on a running job's detail — no timeline/events/files tabs |
| Workflow definition editor                                           | No — API only                                            | Yes, a visual drag-and-drop canvas                                                                     |
| Run monitor + human approvals                                        | Yes (approvals decided via API)                          | Yes (approvals decided in-page)                                                                        |
| Triggers                                                             | No — API only                                            | Yes                                                                                                    |
| Webhook deliveries                                                   | No — API only                                            | Yes                                                                                                    |
| Global artifact ledger (all runs)                                    | No                                                       | Yes                                                                                                    |
| Per-run artifacts                                                    | Yes, download only                                       | Yes, download or in-page preview                                                                       |
| Run file upload (e.g. a contract PDF for a human gate)               | No — API only                                            | Yes, **Upload input file** on the run detail page                                                      |
| Ad-hoc job submission / handoff                                      | No — API only                                            | No — API only                                                                                          |
| Solution-pack import/export                                          | No — API only                                            | Yes, from the Workflows list and workflow editor                                                       |
| Draft-from-plain-language                                            | No — API only                                            | Yes, **Draft with AI** on the Workflows list                                                           |
| Explain, Repair, Suggest workers/triggers                            | No — API only                                            | Yes, in the workflow editor                                                                            |
| Usage metering                                                       | Yes, plus a 7-day chart and a quota/threshold alert      | Yes, no chart, no quota alert                                                                          |
| Audit log                                                            | Yes, filterable by type, rows jump to the job/run/worker | Yes, plain log, no type filter, rows are not clickable                                                 |
| Users & API tokens                                                   | Yes                                                      | Yes                                                                                                    |
| Theme                                                                | Light/Dark toggle                                        | None                                                                                                   |

Keep Atlas's own console open in a second tab when you need to watch a
specific job closely (its tool-call timeline and raw event log go deeper than
anything on flow-designer's Jobs page) or check usage against a quota.
Everything about building, running, and governing a workflow belongs here.

## Not here — API only

flow-designer has no UI for any of the following. They remain reachable
through Atlas's REST API (see the
[API Reference](https://github.com/kaebmoo/atlas-control-plane/blob/main/docs/specs/api-reference-en.md)):

- Submitting an ad-hoc job outside a workflow, with routing/handoff (`POST /api/jobs`).
- A dedicated "manager decision" panel with proposal/acceptance reasoning (visible via run events and audit instead — see §9).
- Staging a binary file for the _start_ node. `POST /api/workflow-runs/{id}/files` needs a run that already exists, so a JSON `attachments` field carries text or metadata, never an upload.

## 1. Start the system

Prerequisites: Atlas already running (see Atlas's own guide, §1) and Bun as
the package manager (`bun.lock` is committed).

```bash
cd /Users/seal/Documents/GitHub/flow-designer
bun install
bun run dev
```

Set at least these server-only environment variables in `.env` (never prefix
any of them with `VITE_` — that would leak them into the browser bundle):

| Variable           | Purpose                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------- |
| `ATLAS_API_ORIGIN` | Private Atlas origin, e.g. `http://127.0.0.1:8787`                                          |
| `SESSION_SECRET`   | Seals flow-designer's own session cookie; minimum 32 characters (`openssl rand -base64 48`) |
| `PUBLIC_ORIGIN`    | This app's own public origin, e.g. `http://localhost:8080` in local dev                     |
| `SESSION_MAX_AGE`  | Optional; session cookie lifetime in seconds (default 28800 = 8 hours)                      |

Open the address `bun run dev` prints (`http://localhost:8080` unless that port was taken),
keep `PUBLIC_ORIGIN` equal to it, and sign in.

## 2. Sign in and sessions

**Sign in** takes **Username** and **Password** and authenticates against
Atlas. Errors are specific: wrong credentials ("Incorrect username or
password."), rate-limiting (a live countdown, e.g. "Atlas is rate limiting
login attempts. Try again in N second(s)."), or Atlas being unreachable
("Atlas is unreachable right now. Try again in a moment.").

flow-designer mints its own secure, httpOnly session cookie on top of Atlas's
bearer token — the token itself is never exposed to browser JavaScript (unlike
Atlas's own console, which keeps the token in `localStorage`).

A banner appears above the page once the session has 5 minutes or less left:
"Atlas session expires in N minute(s)." — and after it lapses: "Atlas session
expiry has passed; the next Atlas request will verify it." Sign-out, expiry,
or Atlas's 5-session-per-user cap can all end a session; the banner explicitly
says not to rely on the browser clock alone.

If Atlas stops responding while cached data is still on screen, a separate
banner reads: "Atlas is not responding. Some data may be cached and stale;
retry the affected panel before acting on it."

**Sign out** (in the sidebar footer) clears all cached data and returns to the
sign-in page — specifically so a second person signing in on the same browser
never sees the previous user's data.

## 3. Navigation

The sidebar groups every page under four labels:

| Group            | Pages                                                 |
| ---------------- | ----------------------------------------------------- |
| **Operate**      | Dashboard, Workflows, Approvals, Runs, Jobs, Triggers |
| **Fleet**        | Workers, Workspaces, Conversations                    |
| **Data & Audit** | Artifacts, Webhook Deliveries, Usage, Audit Log       |
| **System**       | Users & Tokens, Settings                              |

There are no badge counters in the sidebar. A link your role cannot use is
left out: Approvals appears for admins, operators and approvers; Webhook
Deliveries for admins, operators and auditors; Usage and Audit Log for admins
and auditors; Users & Tokens for admins. This is a convenience only — Atlas
checks your role on every call, and a page opened by URL shows a forbidden
state rather than data.

## 4. Dashboard

The landing page ("Mission Control") shows four stat tiles sourced from
Atlas's `GET /api/metrics`:

| Tile                  | Shows                                                |
| --------------------- | ---------------------------------------------------- |
| **Workers Online**    | `online/total`, or "No workers registered"           |
| **Active Runs**       | current count, plus lifetime runs recorded           |
| **Workflows**         | definition count, plus how many triggers are enabled |
| **Approvals Pending** | human gates currently waiting on a decision          |

Atlas provides no 24-hour success-rate aggregate to any role, so the
dashboard does not show one (this is called out on the page rather than
faked). Below the tiles: **Recent Runs** (last 5, linking to **Runs**),
**Fleet** (last 5 workers, linking to **Fleet**), and **Workflows** (a grid of
6, linking to **Workflows**). **View Workflows** is the only header action —
there is deliberately no "New Workflow" shortcut here.

## 5. Fleet: Workers and Workspaces

Workers and workspaces are two separate pages (unlike Atlas's own console,
which shows both on one **Fleet** view).

### Workers

**Workers** lists name, base URL, role, human gate, tags, agent version (or
"not polled"), last error, status, and last seen. Managing workers (add/edit/
delete) needs the Atlas `admin` role; polling needs `admin` or `operator` — a
disabled button always shows why (e.g. "Adding, editing, and removing workers
requires the Atlas admin role — yours is viewer.").

**Poll all** re-polls every worker in sequence (a banner explains this cannot
be cancelled mid-poll). Each row has icon actions: poll, edit, delete.

**Register a worker** / edit dialog fields: **Name**, **Base URL**, **Role**
(free text), **Tags** (comma-separated), **Worker token** (leave blank on
edit to keep the stored token — Atlas never returns it to the browser). Atlas
upserts a worker by `base_url`: saving onto an existing URL during creation
warns and offers to overwrite that worker's name/role/tags; editing onto a
URL that belongs to another worker is a hard block.

**Delete worker** previews which workspaces would cascade-delete with it (or
confirms none do) before the delete button becomes clickable.

**Human gate** shows whether Atlas sends the worker work only right after an
approval (`gate_required`): **Required** (with a shield icon), **Not
required**, or **not reported** on an Atlas without gate-required workers. An
admin changes it with **Require** or **Clear**, behind a confirmation. Once it
is required, Atlas dispatches to the worker only from a workflow node placed
directly after an approval gate that restricts who decides and excludes the
requester, or after a single **All branches** join fed only by such gates.
Ad-hoc jobs, route previews and AI help that would use the worker are refused,
work already admitted finishes, and Atlas records every change in the audit
log.

### Workspaces

**Workspaces** (`canManage` = `admin` or `operator`, a broader gate than
Workers) lists workspace key, company, owning worker (with its status),
directory on the worker, and tags. **Map workspace** / edit dialog fields:
**Worker** (select), **Workspace key**, **Directory on the worker**,
**Company**, **Tags** — upserted by `(worker, key)` with the same
collision/overwrite behavior as workers. **Delete workspace** is explicit that
job history is preserved but loses its link to the deleted workspace.

## 6. Conversations

**Conversations** is a lightweight grouping/tagging list — not a job
composer. Atlas may reuse an internal worker session for a conversation once
a worker reports one, but there is no way to submit a job from this page.

Columns: Conversation (id), Title, Workspace key, Company, Updated. **New
conversation** takes **Title** (required), **Workspace key (optional)**, and
**Company (optional)**. There is no edit or delete action — Atlas has no such
endpoint for conversations, and the list itself is a fixed latest-100 window.
A client-side filter box narrows what's already loaded; it does not query
Atlas for anything outside that window.

## 7. Jobs

**Jobs** lists every job Atlas has recorded, whether routed manually or by a
workflow. Filter by **Workflow** (dropdown), toggle **Group by workflow**,
filter by state chip (`all`, `queued`, `running`, `cancel_requested`,
`succeeded`, `failed`, `cancelled`), and choose a window (25/100/500).

Columns: Job, Prompt, Workflow (linked run + node, when applicable), Worker,
Workspace, Created, Duration, State.

Selecting a row opens a side panel: state, a **Cancel job** button, the full
prompt, a field grid (worker id, execution mode, model, session, started,
duration), routing reason, the callback deadline of a callback job, the job
it was handed off from, its **Handoff** (target worker and workspace, the
follow-up job, and any handoff error), error (if any), a link to **Artifacts
from this job**, and the assistant's output as persisted. While the job is
still running, a live event log streams below it, the same bounded log run
detail shows (§9). There are no Stream/Timeline/Events/Files tabs here — for that level of per-job
detail (tool-call timeline, raw event log, collected files), use
[Atlas's own console](https://github.com/kaebmoo/atlas-control-plane/blob/main/docs/guides/web-user-guide-en.md#4-jobs-output-and-events).

**Cancel job** asks for confirmation ("Cancel job {id}?" / **Keep it
running** / **Request cancellation**) and explains inline when it's blocked
(e.g. the job already reached a terminal state).

## 8. Workflows

### Definitions list

**Workflows** lists every definition (name, description, status, node/edge
counts, version, last updated). **New workflow** creates the smallest valid
graph in Atlas immediately (a single `worker` node, no edges) and opens the
editor directly — there is no local-only draft stage.

**Starter workflows** offers two groups, each card created with one click
(**Create example**). **Examples** are this app's own: **Daily News Brief**,
**Customer Complaint Handler**, **Weekly Sales Report**, and **Blog Post
Pipeline**. **From Atlas** lists Atlas's built-in templates
(`GET /api/workflow-templates`): News Desk, Researcher → Writer → Reviewer,
Coder → Tester → Reviewer, and the Manager-directed loop. These pick workers
by role, and each card names the roles: Atlas creates one only once some
worker has each role, as its role or as a tag, and otherwise its refusal shows
on that card.

**Draft with AI** opens a temporary proposal dialog. Describe the workflow in
plain language, then keep the window open while Atlas calls the configured
builder model; this can take several minutes. Atlas returns the name,
description, explanation, warnings, and a node/edge/policy summary. The
proposal is not saved until you choose **Create as draft & open**. That action
creates one Atlas workflow without a status field, so Atlas defaults it to
`draft`, and then opens the editor. **Discard** leaves Atlas unchanged.

Any proposed triggers are display-only and link to **Triggers**; they are never
created as part of workflow creation. A rejected draft leads with a
plain-language headline; Atlas's exact 400 text is kept verbatim one click away
under **Technical details**, which is what you paste to an operator. If the
instance has no worker tagged `workflow_builder`, the dialog adds a setup hint;
configure that worker before trying again. The browser does not persist the
prompt, and this UI does not retry the billed draft request.

### Editor assists

The saved workflow editor has four proposal-first assists. **Explain** opens a
dialog with Atlas's plain-language explanation and never changes the workflow.
When Save or Check against Atlas returns a validation 400, **Repair with AI**
sends the current graph and policy for a validated preview; **Use repair in
canvas** replaces the unsaved canvas draft only, and never saves automatically.
For worker/manager nodes that have a role but no worker or workspace id,
**Suggest workers** shows Atlas's matched, fallback, or unavailable result and
applies a returned `worker_id` only when you click **Apply worker**. It also
works with Atlas's deterministic local matcher when no builder worker exists.
**Suggest triggers** displays proposed trigger rows; each becomes an Atlas
trigger only after its own **Create trigger** click. Builder-backed assists can
take several minutes, and the UI does not retry them.

Pack import/export controls are described in the Workflow packs section below.

### The editor

Opening a definition opens a true drag-and-drop visual canvas — there is no
raw Graph JSON textarea anywhere in flow-designer. A left-hand palette adds
nodes; a right-hand inspector edits whatever is selected. The canvas is also
keyboard-operable: **Tab** moves between nodes, and with a node selected the
inspector's **Connect to…** control draws an edge without a mouse. **Cmd/Ctrl+Z**
undoes an edit and **Shift+Cmd/Ctrl+Z** redoes it (in-editor only, until you
Save). **Delete** (top of the editor) removes the whole definition after
confirming ("Delete "{name}"? Atlas removes the definition and cascades its
triggers and run history. This cannot be undone.").

Four node kinds, each shown on the canvas with a plain-language label rather
than its internal type:

| Internal type | Canvas label          | What it does                              |
| ------------- | --------------------- | ----------------------------------------- |
| `worker`      | **AI Task**           | Runs an instruction on a connected worker |
| `manager`     | **AI Decision**       | Chooses which connected path runs next    |
| `join`        | **Wait for branches** | Waits for branches before continuing      |
| `human_gate`  | **Human decision**    | Pauses for approval or a choice           |

Inspector fields, by node kind:

- **AI Task** and **AI Decision**: **Prompt** (substitutes `{input.x}`,
  `{artifact.key}`, `{run.x}`, `{node.x}`, `{job.x}`), **Worker id**,
  **Workspace id**, **Role**, **Model**, **Company**, **Tags**, **Execution**
  (`stream` or `callback`), **Budget units**, **Collect files**
  (comma-separated glob patterns).
- **AI Task** only: **Output artifact key**, **Output format** (`text` or
  `json`).
- **AI Decision** only: a fixed note that it must return
  `schema: manager_decision_v1`, and every outgoing edge must be
  `manager_selected`.
- **Wait for branches**: **Mode** (**All branches** / **Any branch** / **A
  set number of branches**, i.e. `all`/`any`/`quorum`); quorum adds a
  **Quorum** number field.
- **Human decision**: the section title switches between **Request approval**
  and **Ask for a choice** depending on whether choices are added. Fields:
  **Label**, **Reason**, a **Choices** list (**Add choice**, per-choice
  id/label, remove button), and **Restrict who decides** (`approvers`). Off,
  anyone with `approvals.decide` decides. On, tick **Roles** (Admin, Operator,
  Approver), type **Users** (one exact username per line), or both, and
  set **Exclude the requester**: whoever started the run, including by firing
  its trigger, then cannot decide or override it. A gate guarding a worker
  that requires a human gate needs both. Fixed note: Atlas has no gate
  timeout, and `max_minutes` does not count the wait.

Every node has a **Delete node** action, with its own confirmation.

If a node uses a worker that requires a human gate and no qualifying gate
comes right before it, Atlas refuses the save and **Check against Atlas**,
and the editor shows the reason on that node, for example "the approval gate
before it must restrict who decides and exclude the requester." A pack import
is refused the same way, with the reason in the import dialog.

A save that leaves the graph and policy as stored, such as a rename or a move
to draft or disabled, is not re-checked against gate-required workers unless
it makes the workflow active, so a stale workflow can still be taken out of
service. To retire one whose named approver can no longer
decide, change only its status: Atlas skips the approver check only for a
status-only change.

Six edge conditions, with the canvas's exact label:

| Internal type          | Label shown                         |
| ---------------------- | ----------------------------------- |
| `always`               | **Always**                          |
| `artifact_equals`      | **Artifact equals a value**         |
| `artifact_in`          | **Artifact is one of**              |
| `manager_selected`     | **Manager selected this path**      |
| `human_selected`       | **Person chose this option**        |
| `max_iterations_below` | **Node has run fewer than N times** |

An edge leaving an **AI Decision** node can only be **Manager selected this
path**; an edge leaving a **Human decision** node with choices can only be
**Person chose this option** — the inspector only offers the legal set per
source node. Condition-specific fields: **Artifact key** + **Path** (both
artifact conditions), **Equals** (`artifact_equals`), **One of**, one value
per line (`artifact_in`), **Choice** dropdown (`human_selected`), **Counted
node** + **Maximum runs** (`max_iterations_below`). Every edge also has a
**Push files** field for file handoff between nodes, disabled until the
policy's `file_handoff` switch (below) is on.

**Run policy** (a left-sidebar button, not a tab — it swaps the inspector) is
entirely form-based:

- **Default reply**: **Workflow reply** (Absent / Explicit none / Webhook,
  with **Callback URL** + **Correlation id** / Clear stored value).
- **Limits** — labeled with Atlas's literal field names: **max_jobs** (total
  jobs a run may create), **max_iterations** (guards a graph cycle — one of
  the two ways to allow a loop), **max_attempts_per_node** (retries before
  failing a node), **max_minutes** (wall-clock budget for the run),
  **requires_human_after_iterations** (pauses for a human once a run has
  iterated this many times), **max_budget_units** (total budget units a run
  may consume).
- **Approval reminders**: **Reminder webhook** (`approval_webhook_url`) and
  **Escalation steps** (`approval_overdue_hours`, comma-separated hours). Atlas
  POSTs a signed `approval_overdue` event to that URL once each time a pending
  human approval passes a step; the panel reads the steps back as a ladder
  (L1 remind, L2+ escalate) because the position in the list _is_ the escalation
  level. Leave both blank to inherit the deployment's `ATLAS_APPROVAL_*`
  defaults — the panel cannot read them, so it says so rather than guessing.
  **The URL must point at something you have built**: Atlas only POSTs, it does
  not send email or chat. `poc/approval_reminder_receiver.py` in the Atlas
  repository is a runnable reference. Whether a reminder was actually sent, and
  whether it arrived, is visible on **Deliveries** (`delivered` / `failed` /
  `blocked` — `blocked` means the URL is not on Atlas's outbound allowlist and
  nothing was sent), where the **all events / approval reminders / run
  completions** chips separate the two kinds of row. **Send a test reminder**
  fires one probe at the saved webhook immediately and reports the outcome, so a
  wrong URL surfaces in a second instead of at the first real threshold days
  later; the probe writes no delivery row and is marked `test: true`.
- **Switches**: **stop_on_first_failure**, **file_handoff** (must be on
  before any edge's **Push files** takes effect).
- **Allow lists**: **allowed_worker_ids**, **allowed_workspace_ids**
  (comma-separated).
- **Suggestions** appears only when the graph has one: a non-blocking note that
  a cheaper shape exists — for example a `worker` node that only re-reads an
  existing artifact to pick its own branch, where a `join` routes the same way
  without spending a model call. Atlas runs the workflow either way; clicking
  the node id selects that node on the canvas.

Toolbar actions include **Auto-arrange**, **Save**/"Saving…",
**Check against Atlas**/"Checking…" (calls Atlas's
`POST /api/workflows/{id}/validate`), the four editor assists above, and
**Test run**/"Starting…". AI results stay proposals until an explicit apply or
create click.

### Application interface

**Application interface** (a left-sidebar button next to **Run policy** — it
swaps the inspector the same way) authors Atlas's optional, authoritative
per-workflow `interface`: a stored input schema, a synthetic sample, and the
public outputs an external caller can rely on. A workflow with no interface
is unaffected — everything below is opt-in.

- **input_schema** — a raw JSON editor for Atlas's bounded, JSON-Schema-like
  profile: types `object`/`array`/`string`/`number`/`integer`/`boolean`/`null`,
  `properties`/`required`/`additionalProperties`/`items`/`enum`/`const`, the
  `min`/`max` keywords, and annotation-only `title`/`description`/`default`/
  `examples`. No `$ref`, no `oneOf`/`anyOf`/`allOf`/`not`, no `pattern` or
  `format`. The root must declare exactly `type: "object"` (or the
  single-entry equivalent `type: ["object"]`) — a nullable or mixed union such
  as `["object","null"]` is rejected, and the same rule applies to every
  object segment on a path the graph's **start** node renders. Local
  diagnostics appear as you type; Atlas's own save-time validation is always
  the final word.
- **sample_input** — a raw JSON editor for a documentation/test example. A
  visible warning says it is persisted on the workflow (and can leave in a
  pack export), so it must stay **synthetic** — never a real name, national
  ID, contact detail, credential, or API key.
- **Public outputs** — a table of the worker output keys the current graph
  can produce, each with a checkbox, an optional title, and an optional
  description. Only a key produced by exactly one worker node can be
  declared; a key more than one node produces is shown disabled, because
  Atlas requires that uniqueness. One declared output can be marked
  **primary_output** — a hint for an external caller, not an execution
  requirement.
- **Clear** removes the interface entirely (Atlas's explicit `null`, not
  merely leaving the fields blank); **Add interface** starts one.
- If the declared schema and the graph's actual `{input.x}`/output usage
  disagree — a start-node path the schema cannot represent, or a worker
  output the interface never declared — a drift warning names the exact
  path, node, or output. Neither source is changed automatically; Atlas's
  own cross-check at save time remains the boundary.
- An interface saved by a **newer** flow-designer, in a `schema_version` this
  build does not recognise, is shown **read-only** with its raw JSON visible
  — Save never re-encodes or silently drops it.

### Test run

**Test run** opens a dialog. Opening it starts nothing — it only reads the
saved graph and, when present, the saved `interface`. The Integration tab's
label names which mode is active:

- **Declared · enforced by Atlas** — the workflow has a `schema_version: 1`
  interface. The Input JSON tab is pre-filled from the stored `sample_input`
  (or `{}` when none is set); typed input is checked locally against the
  stored `input_schema` for fast feedback, and a near-1 MiB size estimate is
  shown as an advisory note that never blocks by itself — Atlas measures the
  actual effective input (after any `default_reply` merge) and is final.
  **Start test run** submits `{ input, expected_workflow_version }`, pinned
  to the workflow version this dialog was opened against. Atlas answers a bad
  business input with **400** naming the field/path, and a stale version with
  **409**; either way the dialog stays open with the typed payload intact —
  neither is retried automatically. The Integration tab generates a
  copy-safe cURL/TypeScript/Python guide from the exact declared contract,
  including the workflow version and the minimum compatible Atlas commit.
- **Observed · not enforced by Atlas** — no usable interface is stored (or
  none was declared at all). Unchanged from before: a raw JSON textarea
  pre-filled from the `{input.x}` paths the saved graph references, with
  placeholder example values (`"<input.topic>"`) that show shape, never a
  type or a default. A path the **start** node's prompt renders is a
  **blocking** error when missing (Atlas would fail the run immediately); a
  path only a later or conditional node uses is a **warning**, because that
  node may never run. `{}` is always valid; a non-object root or malformed
  JSON is refused.

Since Atlas's manager-prompt-parity fix, an **AI Decision** (manager) node's
prompt is substituted exactly like an **AI Task**'s: `{input.x}` in a manager
prompt is a real, executable reference, and the Observed mode's blocking/
warning rule applies to it the same way — a manager **start** node missing a
referenced path blocks; a downstream manager's reference only warns.

Nothing typed in either mode is saved anywhere: not in the browser, not in
the URL, and not in any example you copy or download.

Clicking **Start test run** creates a **real** Atlas run: workers execute,
budget units are consumed, and any configured reply webhook is sent. There is
no dry run. The page then navigates to that run's real `wfr_…` detail page. A
refusal from Atlas stays on screen with the payload intact.

Leaving the editor with unsaved changes prompts **Discard unsaved workflow
changes?** (**Keep editing** / **Discard changes**). A crash-recovery banner
("Restore draft" / "Discard") can restore an unsaved edit — including an
unsaved **Application interface** edit — from the same browser tab after an
accidental navigation or reload; this is local-only recovery, unrelated to
any AI drafting feature.

### Workflow packs

On the Workflows list, **Import pack** reads a `.json` file in the browser and shows a preview
before contacting Atlas: pack name/version, workflow names, trigger count, and signed/unsigned
status. Packs over 5 MiB and invalid JSON are rejected locally. A schema version other than 1 is
shown as an advisory warning, then Atlas remains the authority when you submit.

Import requires the Atlas `workflows.manage` permission. It always creates new workflows; it never
restores, overwrites, or merges existing definitions. A successful import links to the newly
created rows, and a rejected import keeps the dialog and original bundle open so Atlas's message
can be read. Closing the dialog clears the selected file and preview.

On a workflow editor page, **Export pack** downloads a pretty-printed `<workflow-name-slug>.pack.json`
bundle. It contains the graph, policy, interface (including synthetic `sample_input`), and
triggers. `default_reply` is not included in a pack; do not put sensitive or real user data in
sample input or trigger configuration.

## 9. Runs

### List

**Runs** lists every workflow run: id, workflow (linked), created, started,
duration, state. Filter by state chip (`all`, `running`, `queued`, `paused`,
`waiting_for_human`, `recovery_required`, `succeeded`, `failed`, `cancelled`)
and window (25/100/500).

### Detail

Opening a run shows, in order:

- A **recovery panel** (only when relevant): interrupted nodes, their job,
  attempt count, and whether a callback is still pending on the worker side.
- **Run control**: **Pause**, **Resume**, or — for `recovery_required` —
  **Authorize retry & resume** (confirmation explicitly warns Atlas submits a
  **new** job per incomplete node rather than reattaching to the old one).
  **Cancel** has its own confirmation. Every confirmation's dismiss button
  reads **Leave it alone**.
- The **run graph**: a read-only canvas of the frozen graph snapshot (not the
  live editable definition). A "start" badge marks the entry node; each
  node's border color reflects its runtime state (running/waiting/succeeded/
  failed or interrupted/skipped); matched edges (the path Atlas actually
  took) draw thicker and in the accent color.
- **Live job events**: inline, only for jobs behind currently-running nodes.
  Phases are shown literally: connecting, streaming, stale, reconnecting
  (with attempt count and backoff), closed, or — on failure — disconnected,
  session expired, access denied, job not found. Up to 4 concurrent streams;
  the visible log is capped with a note on how much is buffered above it.
- **Run input**: the exact payload Atlas stored for this run, collapsed behind
  "Show the input this run was started with". It carries a
  personal/sensitive-data warning because it is the caller's own data, is
  capped at 32,000 characters (with a note when cut), and appears **only
  here** — never on the Runs list. It includes the reserved `_meta` envelope,
  which is where a reply webhook is configured. The section is absent when the
  run was started with no input at all.
- **Application interface**: the workflow version and interface
  `schema_version` this run actually started against, frozen at creation —
  never a re-read of the current live workflow definition, which may have
  been edited or deleted since. A collapsed section shows the exact
  `input_schema` and declared outputs (primary marked) this run was declared
  against. A run with no interface snapshot — a legacy run, or one against a
  workflow that never had an interface — says plainly that no authoritative
  contract is available, rather than guessing from the workflow's current
  state.
- A **Runtime nodes** table (node, job, attempt, duration, error, state) and
  a **Runtime edges** table (from, to, whether the condition matched).
- A **Human gate required (node)** note when Atlas refused to dispatch a node
  because its worker requires a human gate. Either the run's path to the node
  does not qualify (`worker_gate_required`), or the step was already
  dispatched once under its approval (`worker_gate_required_recovery_replay`).
  Both need a new run.
- **Approvals**: one row per gate reached, with **Approve** (or one button
  per choice) and a **Reject** confirmation ("Reject this gate and fail the
  run?" / **Reject and fail the run**). A decided gate shows its timestamp;
  gates are undecidable a second time. There is no separate "manager
  decisions" panel — a manager node's outcome shows up like any other node in
  Runtime nodes/the canvas, labeled **AI Decision**. A gate still waiting shows
  whether anyone has been chased: **Overdue reminder sent** or **Escalated to
  level N**, with a link to the matching Deliveries rows. No line means no
  reminder has gone out — either the gate is not old enough, or this workflow
  has no reminder webhook configured.
- **Artifacts**: key, kind, size, created, and a **Download** or **Preview**
  action (never both — `file_ref` artifacts download, everything else
  previews in a dialog capped at the first 32,000 characters). A key this
  run's own interface snapshot declares as a public output carries a
  **declared** badge (**· primary** when it is the primary output); a key
  only the graph snapshot's worker nodes produce, with no declared interface,
  carries the older **observed** badge instead — both are possible, not
  guaranteed. An artifact written while the page is open appears on its own —
  the table refreshes when
  live events report a change and once more when the run reaches a terminal
  state, so a test run's output needs no reload. **Upload input file** attaches
  a file to the run as a `file_ref` artifact keyed `upload_<name>`, which an
  edge hands to a worker through `push_files: ["upload_*"]`. Start the run held
  (paused) from the Test run dialog, attach everything here, then Resume — that
  order can never race the first node's dispatch, and the button is disabled
  with a reason once the run is terminal. Re-attaching the same filename
  replaces what is there; a different filename is added alongside it, because
  Atlas has no operation that removes an artifact. A single file is capped by
  `ATLAS_MAX_UPLOAD_BYTES` (see `docs/CONFIGURATION.md`).
- **Webhook delivery attempts** for this run, with a **Send webhook now**
  button and a **Retry webhook** button on `failed`/`blocked` rows (see §11
  for the full Deliveries page).
- **Run events**: a paginated table (seq, at, event, node, payload) with
  **Load more events** for older history.

### Approvals inbox and gate approvers

**Approvals** lists the human gates waiting for _you_, newest first, and works
on a phone. Atlas does the filtering (`eligible=me`): a gate whose workflow
names approvers appears only for those people or roles, and a gate without
approvers appears for anyone who can decide. Each card shows the gate, its
reason, the run (open it to review the artifacts), how long it has waited and
whether a reminder went out. **Approve**, **Reject** and branch choices ask
for confirmation; the card then moves to **Decided just now** with Atlas's
receipt, for example `Decided by alice · eligible approver`.

The **approver** role reads what a viewer reads and decides the gates assigned
to it, plus any gate that names no approvers (as admins and operators can); it
cannot run jobs or edit workflows. On run detail, a decided gate
shows the same receipt (`eligible approver`, `admin override`, or
`pre-assignment rule` for gates without approvers), and a run started by a
trigger shows the trigger and who created it.

If you are not among a gate's approvers, the page says **Not an eligible
approver** instead of offering buttons Atlas would refuse (it audits every
refused attempt). An admin gets **Admin override…**, which asks for the
decision and a reason of 1–500 characters; Atlas records it as an override and
keeps the reason in the audit log. When the gate excludes the run's requester,
that person cannot override it either. Firing a trigger makes you the run's
requester; the trigger's creator, shown on run detail, is provenance only. A pending gate
that Atlas could staff with nobody shows **No eligible approver** with the
same override, or the run can be cancelled. On an Atlas without gate
approvers, the inbox lists every pending approval and says so.

## 10. Triggers

**Triggers** is a table (not cards): Trigger (name/type/id), Starts (linked
workflow), Configuration (a summary; webhook rows also show the exact
`POST /api/workflow-triggers/{id}/fire` path with a copy button), Fired
(last/next), Last event (a single status pill plus error, if any), Enabled
(switch), and row actions: Fire, History, Edit, Delete. **Fire** asks for
confirmation and says that you become the run's requester, so you cannot
decide or override its gates that exclude the requester. The dialog also holds
the **Run input JSON** that Atlas starts the run with. It starts from the
workflow's declared sample input, or `{}` when there is none or the page cannot
read it. **Fire trigger** stays off until the input is a JSON object and, when
the page can read the workflow's declared input schema, meets it. A Draft or
Disabled workflow gets a warning, because Atlas will start no run for it.
Atlas stores the input with the fire and with any run it starts; History does
not show it. Afterwards the row says whether a run started, with a link to it,
or why none did, for example that the workflow is Draft or the trigger is
disabled. **History** lists the trigger's latest 50 events, newest first, with
their state, run and error. Atlas records each fire as `received`, then
`started` (with its run) or `failed`; a fire it did not act on is `ignored`.

The six trigger types are unchanged from Atlas's API: `manual`, `schedule`,
`webhook`, `workflow_run_completed`, `artifact_created`,
`worker_status_changed`. **New trigger** / **Edit trigger** is fully
form-driven — there is no raw Config-JSON textarea:

| Type                     | Fields                                                                                                                                     |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `schedule`               | **Every N minutes** or **Once a day at** (Atlas's host clock is called out explicitly, not the browser's)                                  |
| `workflow_run_completed` | **Source workflow** ("Any workflow"), **Run state** ("Any state" / succeeded / failed / cancelled)                                         |
| `artifact_created`       | **Source workflow**, **Artifact key** ("Any key"), **Artifact kind** ("Any kind" / text / json / markdown / file_ref / summary / decision) |
| `worker_status_changed`  | **Worker** ("Any worker"), **New status** ("Any status" / online / offline)                                                                |
| `webhook`                | none — shows the fixed fire path instead                                                                                                   |
| `manual`                 | none — fires only from the Fire button or a direct API call                                                                                |

Deleting a trigger warns that it deletes the trigger's whole fire history too
(runs it already started are kept). There is no Suggest-triggers helper.

## 11. Webhook Deliveries

**Webhook Deliveries** lists every signed callback Atlas sends out — both the
result of a finished run and a reminder for an approval left waiting: Event,
Delivery ID, Run (linked), Target URL, Created, Delivered, Attempts (`n/max`),
Last error, Status. **Event** reads _Run completion_, _Approval reminder_, or
_Approval escalation L2_, with the gate's label underneath, so the two kinds of
row are told apart without decoding an id. The four statuses are `pending`,
`delivered`, `failed`, `blocked`; a `blocked` row's reason is shown in full,
because it names the host Atlas refused and is the whole explanation for that
row. Filter by status chip, by event chip (**all events / approval reminders /
run completions**, applied in the browser over the fetched window), or by run id
("Filter by run id (applied by Atlas)"). **Retry webhook** is offered only on `failed`/`blocked`
rows, and only to `admin`/`operator` (Atlas still enforces this server-side
regardless of what the button shows).

## 12. Artifacts

**Artifacts** is the cross-run ledger backed by Atlas's `GET /api/artifacts`
— every run's artifacts in one newest-first list, metadata-only (no artifact
content is ever inlined in the list itself). Filter by kind chip (`text`,
`json`, `markdown`, `file_ref`, `summary`, `decision`), by run id, job id, or
key, and choose a window (25/100/500). Columns: Key, Kind, Produced by
(links to the run, or shows the job id), Size, Created, and a **Download** or
**Preview** action exactly like the per-run Artifacts panel (§9).

The footer is explicit that this list is a window over the total, while a
single run's own Artifacts panel (§9) is always the complete, untruncated set
for that run.

## 13. Usage & Metering

**Usage & Metering** reads Atlas's append-only usage ledger. Pick **From**/
**To** (inclusive) or leave both blank for the last 30 days — Atlas places no
limit on this endpoint, so an unbounded request would return the entire
ledger, and the page says so explicitly.

Four tiles: **Workflow runs** (plus how many succeeded), **Jobs** (plus job
wall time), **Budget units** (plus run wall time), **Tokens** (prompt/
output, worker-reported). Below them, an estimated-cost line is explicit that
this is "a per-event visibility estimate Atlas froze at write time, not a
billable charge" — Atlas meters usage; it does not price, invoice, or
enforce quotas. **There is no chart and no quota/threshold alert on this
page** — contrast with Atlas's own Usage view, which has both.

An events table (kind, status, units, tokens, est. cost, run/job, actor) is
capped at 200 visible rows even when more match; **Export CSV** always
contains the full range.

## 14. Audit Log

**Audit Log** renders as a monospace log, not a table: timestamp, `[actor]`,
action, `→ resource`, and detail — not a structured column layout. Filter by
window (25/100/500) and by date range; **there is no filter by action type**
(job/workflow/worker/approval) and **rows are not clickable** — both are
things Atlas's own Audit view added instead (see that guide, §6). **Export
CSV** covers the full filtered range.

## 15. Users & Tokens

Admin-only; other roles see a forbidden state. **Create user** takes
**Username**, **Password**, **Role** (`admin`, `operator`, `viewer`,
`auditor`, `approver`), and **Status** (`active`, `disabled`) — there is no separate
"suspend" button, just this status field.

Unlike Atlas's own console, editing or deleting your own account is **never
hard-disabled** here — it's warned instead ("This is your own account:
demoting or disabling it takes effect on your next request and can lock you
out of this page" / "...deleting it revokes the session you are using right
now").

**API tokens**: **Mint token** takes **User**, **Token name**, and an
optional **Expiry** (UTC). The minted value is shown exactly once — "Atlas
stores only a hash, so this value cannot be shown again — not after closing
this dialog, not after a reload" — with a **Copy** button and a **Done —
discard the value** close action. Tokens can be renamed or revoked
afterward; revoking one currently backing a live session signs that session
out on its next request.

## 16. Settings

**Settings** is intentionally almost empty: three read-only rows (Atlas
version, schema version, server time) sourced from `GET /api/metrics`, plus a
short note explaining that Atlas has no authenticated settings API, so there
is nothing else to configure here — not a theme toggle, not a profile
editor. (An earlier revision of this page showed fabricated hostname/TLS/
integration details; those were removed as invented.) flow-designer has no
light/dark theme toggle anywhere, unlike Atlas's own console.

## 17. Troubleshooting

| Symptom                                                               | Check                                                                                                                                                                                                      |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stuck on "Signing in" or repeated rate-limit message                  | Wait out the countdown shown; Atlas rate-limits login attempts                                                                                                                                             |
| Session-expiry banner appears mid-task                                | Save your work; sign in again once it lapses — the 5-session cap can also have evicted this session from another sign-in                                                                                   |
| "Atlas is not responding" banner                                      | Atlas is unreachable; retry the affected panel once it recovers rather than trusting the cached numbers on screen                                                                                          |
| A page shows a forbidden state                                        | The signed-in user's Atlas role does not permit it — Users & Tokens, for instance, is admin-only                                                                                                           |
| Workflow won't Run                                                    | Fix every item in the editor's live Checks list first, then **Save**, then **Test run**                                                                                                                    |
| Need to pass run input (`{input.x}`)                                  | Use **Test run** and enter it on the Input JSON tab — see §8                                                                                                                                               |
| **Start test run** is disabled                                        | Either the JSON is malformed or its root is not an object, or a path the start node renders is missing — the message above the button says which                                                           |
| Need to attach a file to a run, or submit an ad-hoc job               | Attach a file with **Upload input file** on run detail (§9). An ad-hoc job is API-only today; see [API Reference](https://github.com/kaebmoo/atlas-control-plane/blob/main/docs/specs/api-reference-en.md) |
| Need deep per-job debugging (tool calls, raw events, collected files) | Use [Atlas's own console](https://github.com/kaebmoo/atlas-control-plane/blob/main/docs/guides/web-user-guide-en.md#4-jobs-output-and-events) instead of this app's Jobs page                              |

For the underlying Atlas concepts (node types, join modes, conditions,
artifact kinds, policy fields, trigger types) see
[Concepts & Reference](https://github.com/kaebmoo/atlas-control-plane/blob/main/docs/concepts-en.md).
For the full API surface, see the
[API Reference](https://github.com/kaebmoo/atlas-control-plane/blob/main/docs/specs/api-reference-en.md).
