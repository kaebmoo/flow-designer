# Demo stack runbook

How to point flow-designer at Atlas's one-command demo stack. Verified on 2026-12-03 against
Atlas `c36e9c5` (`scripts/demo_stack.py`, Atlas #70). Every step below was run against the real
script, except pointing flow-designer at a `--port 0` stack and `bun run dev --host 127.0.0.1`.
The gate's separation of duties (Atlas #72) was checked against `659174f` the same day:
`demo-operator` and `demo-admin` each looked at a run waiting at the gate, `demo-admin` tried to
override a run it started, and `demo-approver` decided the parked run. Deciding the runs in
steps 4 and 5 as `demo-approver` was not clicked at either commit; they wait at the same
restricted gate as the parked run, which was. Two rules were read in Atlas's code, not
clicked: an admin override with a reason succeeds on a run someone else started
(`_approval_method` and the reason check), and a fired run's requester is the account that
fired it (the `/fire` handler passes the caller to `start_workflow`; ADR 0004 decision 12).

The demo stack is the real Atlas on a temporary database, with a scripted mock worker. Atlas
imports its bundled packs, creates five demo accounts and leaves one "Citizen complaint
handling" run parked at its human gate. flow-designer has no demo mode and needs none: it talks
to this Atlas exactly as it talks to any other.

## Before you start

- An Atlas checkout at `659174f` or later, and Python 3 (Atlas recommends 3.11 or newer). Atlas
  uses the standard library only, so there is nothing to install.
- Nothing else listening on `127.0.0.1:8787`. A local Atlas started the usual way uses the same
  port, so stop it first, or see [Port 8787 is taken](#port-8787-is-taken).
- flow-designer's `.env` (copied from `.env.example`) holds:

  | Variable           | Value                   | Why                                                                            |
  | ------------------ | ----------------------- | ------------------------------------------------------------------------------ |
  | `ATLAS_API_ORIGIN` | `http://127.0.0.1:8787` | The demo stack's default address                                               |
  | `PUBLIC_ORIGIN`    | `http://localhost:8080` | Required (checked on the first request); keep it equal to the address you open |
  | `SESSION_SECRET`   | 32 or more characters   | Seals the session cookie (`openssl rand -base64 48`)                           |

## 1. Start the demo stack

```bash
python3 scripts/demo_stack.py
```

Run this from the Atlas checkout. It is ready when it prints `Press Ctrl+C to stop`. Before that,
it prints:

- the Atlas URL (`http://127.0.0.1:8787`);
- a table of the five demo accounts and their passwords, which are new on every start and are
  never written to disk unless you redirect this output to a file;
- the parked run's ID and its approval's ID;
- a reminder that `demo-operator` started that run and cannot approve it.

The last line is `DEMO_STACK_READY {json}` for scripts. Its keys are `url`, `run_id`,
`approval_id`, `data_dir`, `users` (each with `role` and `password`) and `bind`.

The stack binds to loopback only and keeps authentication on. It ignores `ATLAS_*` environment
variables and Atlas's `.env`.

## 2. Start flow-designer

```bash
bun run dev
```

Run this from the flow-designer checkout, then open the address Vite prints (`http://localhost:8080`
unless that port was taken) and sign in with one of the demo accounts. If Vite picked another
port, set `PUBLIC_ORIGIN` to it and restart.

The dev server listens on every network interface, unlike the demo stack. On a shared network,
set `PUBLIC_ORIGIN=http://127.0.0.1:8080` first, then start it with
`bun run dev --host 127.0.0.1` and open that address.

| Account         | Atlas role | In the demo                                                     |
| --------------- | ---------- | --------------------------------------------------------------- |
| `demo-admin`    | admin      | Everything, including Workers and Users; gate only by override  |
| `demo-operator` | operator   | Started the parked run; starts runs, but cannot decide the gate |
| `demo-approver` | approver   | The one eligible approver; decides the gate from **Approvals**  |
| `demo-viewer`   | viewer     | Reads only                                                      |
| `demo-auditor`  | auditor    | Reads, plus the audit log and webhook deliveries                |

The demo stack sets the stored workflow's gate `approvers` to
`{"roles": ["approver"], "exclude_requester": true}`; the bundled pack is unchanged. So:

- `demo-approver` is the only eligible approver. It finds every pending gate in **Approvals**.
- The account that started a run can never decide that run's gate, admin included. A run
  started from the Triggers page counts the account that confirmed **Fire trigger** as its
  requester.
- `demo-operator` sees "Not an eligible approver" on the run page and nothing in **Approvals**.
- `demo-admin` also sees nothing in **Approvals**, but gets **Admin override…** on the run page.
  The override works, with a required reason that Atlas audits, only on a run someone else
  started. On a run `demo-admin` started, Atlas refuses it and the dialog says "Not allowed".

## 3. Walk through it

1. **Sign in as `demo-approver`.** The dashboard shows one pending approval, one run in
   `waiting_for_human`, the worker `demo-mock` online and two workflows.
2. **Open Approvals.** The gate "Approve the drafted response before it is published" offers its
   two choices, **Approve and publish** and **Reject (return for revision)**, plus a plain
   **Reject**. A gate with choices is decided by choosing one, and flow-designer sends that
   choice to Atlas's choose endpoint, not its approve endpoint.
3. **Choose Approve and publish** and confirm. Atlas records the decision, the `publish` step
   runs on the mock worker, and the run ends `succeeded` with three artifacts: `triage`,
   `draft_response` and `published`. Run detail shows who decided and when.
4. **Start another run** as `demo-operator` or `demo-admin`:
   1. Go to **Workflows**, open **Citizen complaint handling** and press **Run live test**.
   2. The input is filled in from the workflow's declared sample input. Press **Start live test**.
   3. The run reaches the gate within seconds and waits there.
   4. Sign in as `demo-approver` and decide it in **Approvals** or on the run page. Choosing
      **Reject (return for revision)** ends the run `succeeded` without publishing; the
      `publish` step stays "not started".
5. **Or fire the manual trigger**, as `demo-operator` or `demo-admin`. Go to **Triggers** and
   press **Fire** on "Citizen complaint intake". **Run input JSON** is filled in from the same
   sample input. Press **Fire trigger**: the row says "Run started" and links the run, which
   waits at the gate like the one above; decide it as `demo-approver`. Without `complaint` in
   the input, the dialog says `$: missing required property 'complaint'.` and keeps **Fire
   trigger** off.

The plain **Reject** button is different from the "Reject (return for revision)" choice: it
rejects the gate outright, and Atlas fails the whole run (`human approval rejected at review`).

One thing does not work in this demo, by design: **Document Brief**. It is imported, but it
collects files and needs a real thClaws worker.

## 4. Stop it

Press Ctrl+C in the demo stack's terminal. It waits briefly for in-flight work, prints
`DEMO_STACK_STOPPED {…}` and then `Demo stack stopped; temporary data removed.` A second Ctrl+C
force-quits and leaves the temporary directory behind; the stack prints its path.

An open flow-designer tab then shows **Atlas unreachable**. After the next start, that tab's
session goes back to sign-in, and the passwords are new.

## Troubleshooting

### Port 8787 is taken

The stack stops at once with `Demo stack startup failed: Port 8787 is already in use`. Either
stop whatever holds the port, which is often your own Atlas, or start the stack on a free port:

```bash
python3 scripts/demo_stack.py --port 0
```

Set `ATLAS_API_ORIGIN` in flow-designer's `.env` to the URL it prints, then restart
`bun run dev`.

### Atlas unreachable

The demo stack is not running, or `ATLAS_API_ORIGIN` points somewhere else.

### A demo account cannot sign in

The demo accounts exist only in the demo stack's temporary database. Check that
`ATLAS_API_ORIGIN` names the demo stack, and use the passwords from its latest start.
