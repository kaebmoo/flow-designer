/**
 * The inspectors: one for a node, one for an edge, one for the workflow policy.
 *
 * Every field here maps to a field Atlas's schema declares. That is the whole design rule —
 * the scaffold this replaces had inputs for an expression evaluator, a gate timeout, a loop
 * collection, and a fan-out branch count, none of which exist anywhere in Atlas. (Per-gate
 * approvers do since Atlas G1, and the gate inspector edits them.) A field with no Atlas counterpart is worse than a missing feature: an operator fills
 * it in, saves successfully, and believes something is configured.
 *
 * Conditions live in the *edge* inspector because that is where Atlas keeps them. There is no
 * true/false port pair to look for: a two-way branch is two edges with two conditions, and if
 * no outgoing condition matches, Atlas schedules nothing.
 */

import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { ChevronRight, Clock, Lightbulb } from "lucide-react";

import { workersQuery, workspacesQuery } from "@/lib/atlas-queries";
import { useTestApprovalWebhook } from "@/lib/atlas-mutations";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  CONDITION_TYPES,
  EXECUTION_MODES,
  IDENTIFIER_PATTERN,
  JOIN_MODES,
  POLICY_LIMITS,
  describeCondition,
  edgeIsInCycle,
  hasLoopGuard,
  isConnectionAllowed,
  isIdentifier,
  GATE_APPROVER_ROLES,
  type ConditionType,
  type GateApprovers,
  type GraphCondition,
  type GraphEdge,
  type GraphNode,
  type HumanGateNode,
  type JsonObject,
  type JsonValue,
  type ManagerNode,
  type WorkerNode,
  type WorkflowGraph,
  type WorkflowAdvisory,
  type WorkflowPolicy,
} from "@/lib/workflow-graph";
import { counted } from "@/lib/plural";
import { roleLabel } from "@/lib/atlas-mappers";
import { NODE_PRESENTATION } from "./workflow-node-presentation";

export type WorkflowDefaultReply = JsonObject | null | undefined;

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-b border-border px-4 py-4 last:border-b-0">
      <h3 className="mb-3 font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
        {title}
      </h3>
      <div className="space-y-3">{children}</div>
    </section>
  );
}

/**
 * A collapsible section, for the fields an operator rarely needs (advanced routing, allow-lists).
 *
 * Native `<details>` so it works without a mouse and is announced correctly by a screen reader —
 * the field bindings inside are unchanged, only their visibility defaults to closed.
 */
function DetailsSection({
  title,
  defaultOpen = false,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  return (
    <details className="group border-b border-border last:border-b-0" open={defaultOpen}>
      <summary className="flex cursor-pointer list-none items-center gap-1.5 px-4 py-4 font-mono text-[10px] uppercase tracking-widest text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none">
        <ChevronRight
          className="size-3 shrink-0 transition-transform group-open:rotate-90"
          aria-hidden="true"
        />
        {title}
      </summary>
      <div className="space-y-3 px-4 pb-4">{children}</div>
    </details>
  );
}

/**
 * A labelled control.
 *
 * The label *wraps* its control rather than sitting beside it. A `<label>` with neither `for`
 * nor a nested control is not associated with anything: a screen reader announces an unlabelled
 * text box, and clicking the caption does not focus the field. Wrapping is the version that
 * needs no generated id to keep in sync.
 */
function Field({
  label,
  code,
  hint,
  error,
  children,
}: {
  label: string;
  /**
   * The Atlas field this control writes, when the label is a human rendering of it.
   *
   * Both are shown. The label alone would hide the name an operator needs to read Atlas's own
   * error messages and API docs; the key alone is what the panel used to do, which is the
   * Machine-Voice Rule run backwards — an identifier standing in for a human label. Human voice
   * leads, machine voice follows, exactly as DESIGN.md has it everywhere else.
   */
  code?: string;
  hint?: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label className="block space-y-1.5 text-xs font-medium text-foreground">
        <span className="flex flex-wrap items-baseline gap-x-2">
          <span>{label}</span>
          {code ? (
            <code className="font-mono text-[10px] font-normal tracking-wide text-muted-foreground">
              {code}
            </code>
          ) : null}
        </span>
        {children}
      </Label>
      {/* role="alert" announces the refusal when it appears; the field itself already flags
          aria-invalid. */}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {!error && hint ? <p className="text-[11px] text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/** A plain select styled like the rest of the inspector, without a portal to fight the canvas. */
function Choose<T extends string>({
  value,
  options,
  onChange,
  id,
}: {
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
  id?: string;
}) {
  return (
    <select
      id={id}
      value={value}
      onChange={(event) => onChange(event.target.value as T)}
      className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

/** Comma-separated text ↔ string array, for the two Atlas fields that are lists of short ids. */
function listToText(value: string[] | undefined): string {
  return (value ?? []).join(", ");
}

function textToList(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function hoursToText(value: number[] | undefined): string {
  return (value ?? []).join(", ");
}

/**
 * A text field whose value is a parsed list, editable left to right.
 *
 * Deriving the displayed string from the parsed array is what the allow-list fields do, and it
 * is wrong the moment the separator itself is meaningful: typing `72, 168` re-parsed on every
 * keystroke renders `72168`, because the instant after the comma the list is still `[72]` and
 * the comma is not in it. The raw text is therefore the state while the field is being edited,
 * and the parsed value is derived from it — never the other way round. Props still win when the
 * value changes from somewhere else (an AI apply, an undo), detected by comparing the parsed
 * forms rather than the strings, so `72,168` is not reformatted under the cursor.
 */
function HoursInput({
  value,
  onChange,
  placeholder,
}: {
  value: number[] | undefined;
  onChange: (next: number[] | undefined) => void;
  placeholder?: string;
}) {
  const [text, setText] = useState(() => hoursToText(value));
  const [lastParsed, setLastParsed] = useState(() => hoursToText(value));
  const external = hoursToText(value);
  if (external !== lastParsed) {
    setLastParsed(external);
    setText(external);
  }

  return (
    <Input
      inputMode="numeric"
      value={text}
      onChange={(event) => {
        const next = event.target.value;
        setText(next);
        const parsed = textToHours(next);
        setLastParsed(hoursToText(parsed));
        onChange(parsed);
      }}
      placeholder={placeholder}
      className="font-mono text-xs"
    />
  );
}

function textToHours(value: string): number[] | undefined {
  const parts = value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  if (parts.length === 0) return undefined;
  // Non-numeric text becomes NaN rather than being dropped, so a typo surfaces as a validation
  // problem the operator can see instead of silently deleting a step they meant to keep.
  return parts.map((item) => (/^\d+$/.test(item) ? Number(item) : Number.NaN));
}

/**
 * Atlas builds every policy message as `<field> must …`, so the field's own error is the issue
 * that starts with its key. Matching on the prefix keeps one source of truth for the wording
 * instead of restating each rule next to its control.
 */
function policyFieldError(issues: string[], field: string): string | undefined {
  return issues.find((issue) => issue.startsWith(field));
}

/**
 * What the comma-separated hours actually mean, spelled out.
 *
 * The list's INDEX is the escalation level Atlas sends to the receiver, and that is invisible in
 * `72, 168`. Reading it back as a ladder is the whole reason a plain text input is enough here:
 * cheap to type, and the consequence is stated rather than implied.
 */
function EscalationLadder({
  hours,
  hasWebhook,
}: {
  hours: number[] | undefined;
  hasWebhook: boolean;
}) {
  const steps = (hours ?? []).filter((value) => Number.isInteger(value) && value > 0);
  if (steps.length === 0) {
    return (
      <p className="text-[11px] text-muted-foreground">
        No steps set — Atlas uses the deployment default, and sends nothing if that is unset too.
      </p>
    );
  }
  return (
    <>
      {/* Steps without a URL read as a promise the policy cannot keep: the ladder below says
          "remind after 72 h" while nothing is addressed to send it to. The deployment default
          may well cover it, which is why this states the condition rather than claiming a
          failure — the panel cannot read that default. */}
      {!hasWebhook ? (
        <p className="text-[11px] text-muted-foreground">
          No webhook set above, so these steps only fire if this deployment configures a default
          one.
        </p>
      ) : null}
      <ol className="space-y-1">
        {steps.map((value, index) => (
          <li key={`${index}:${value}`} className="flex items-baseline gap-2 text-[11px]">
            <Clock
              className="size-3 shrink-0 translate-y-0.5 text-muted-foreground"
              aria-hidden="true"
            />
            <span className="font-mono text-[10px] tracking-wide text-muted-foreground">
              L{index + 1}
            </span>
            <span className="text-foreground">
              {index === 0 ? "Remind" : "Escalate"} after{" "}
              <span className="font-mono text-[11px]">{value} h</span>
              {/* "waiting at the gate", not "after the run starts": the clock begins when the
                approval is created, so a gate reached on day two fires on day two plus this. */}
              <span className="text-muted-foreground">
                {" "}
                waiting · about {Math.round(value / 24)} days
              </span>
            </span>
          </li>
        ))}
      </ol>
    </>
  );
}

/**
 * Send one synthetic reminder and say what happened.
 *
 * The alternative was to build a gate, start a run, and wait out the threshold — days — to learn
 * whether anything is listening. Atlas resolves the SAME url the sweep would and answers with
 * its own words, so "blocked by the allowlist" and "nothing answered" arrive here in one round
 * trip instead of surfacing as a `failed` ledger row nobody was watching.
 *
 * It sends against the STORED policy, so a URL typed but not yet saved is not what gets probed —
 * the copy says so rather than letting a green result vouch for an unsaved value.
 */
function TestWebhookAction({ workflowId }: { workflowId: string }) {
  const test = useTestApprovalWebhook();
  const result = test.data;
  return (
    <div className="space-y-1.5">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={test.isPending}
        onClick={() => test.mutate({ workflowId })}
      >
        {test.isPending ? "Sending…" : "Send a test reminder"}
      </Button>
      <p className="text-[11px] text-muted-foreground">
        Uses the saved webhook, not unsaved edits. The body is marked <code>test: true</code> so a
        receiver can ignore it.
      </p>
      {/* role="status" because the outcome arrives after the click without moving focus. Hue is
          paired with a word in every branch — no state is carried by colour alone. */}
      {test.isError ? (
        <p role="status" className="text-xs text-destructive">
          Could not run the test: {String((test.error as Error)?.message ?? test.error)}
        </p>
      ) : result?.ok ? (
        <p role="status" className="text-xs text-success">
          Delivered — the receiver answered {result.status ?? 200}.
        </p>
      ) : result ? (
        <p role="status" className="text-xs text-destructive">
          Not delivered. {result.reason ?? "Atlas gave no reason."}
        </p>
      ) : null}
    </div>
  );
}

function optionalNumber(value: string): number | undefined {
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

/**
 * Worker and workspace routing, picked from Atlas's real inventory rather than typed.
 *
 * These two fields used to be free-text id boxes, which is how an operator pinned a node to the
 * workspace `data` (`flow-designer/data`) when they meant `thclaws` (the repo root): the id is
 * opaque, and nothing on screen said which directory it resolved to. So each option carries the
 * name, the id, and — for a workspace — the directory and the worker that owns it, before the
 * choice is made. The saved value is still the bare id string Atlas's schema declares.
 *
 * Both lists come from the same reads the Fleet and Workspaces pages use, so this adds no Atlas
 * surface; the cache is usually already warm.
 */
function AgentRoutingFields({
  node,
  onChange,
}: {
  node: WorkerNode | ManagerNode;
  onChange: (next: GraphNode) => void;
}) {
  const workers = useQuery(workersQuery());
  const workspaces = useQuery(workspacesQuery());

  const workerId = node.worker_id ?? "";
  const workspaceId = node.workspace_id ?? "";
  const workerList = workers.data ?? [];
  const workspaceList = workspaces.data ?? [];

  // A workspace belongs to exactly one worker and Atlas rejects a mismatched pair, so pinning a
  // worker narrows the offer to that worker's directories — the UI refuses the mistake first.
  const offered = workerId ? workspaceList.filter((w) => w.workerId === workerId) : workspaceList;

  const workerOptions = [
    { value: "", label: "None — route by role, tags, or company" },
    ...workerList.map((w) => ({ value: w.id, label: `${w.name} — ${w.id}` })),
  ];
  // An id Atlas no longer lists (a deleted worker, or a list that failed to load) is still what
  // the graph holds. Dropping it from the options would rewrite the node the moment anything
  // else on this panel changed, so it stays selectable and labelled for what it is.
  if (workerId && !workerList.some((w) => w.id === workerId)) {
    workerOptions.push({ value: workerId, label: `${workerId} — not in Atlas's worker list` });
  }

  const workspaceOptions = [
    { value: "", label: "None — route by company or the worker's default" },
    ...offered.map((w) => ({
      value: w.id,
      label: `${w.workspaceKey} — ${w.workspaceDir} — on ${w.workerName} — ${w.id}`,
    })),
  ];
  const mismatched = workspaceId ? workspaceList.find((w) => w.id === workspaceId) : undefined;
  const belongsElsewhere =
    workerId !== "" && mismatched !== undefined && mismatched.workerId !== workerId
      ? mismatched
      : undefined;
  if (workspaceId && !offered.some((w) => w.id === workspaceId)) {
    workspaceOptions.push({
      value: workspaceId,
      label: mismatched
        ? `${mismatched.workspaceKey} — ${mismatched.workspaceDir} — on ${mismatched.workerName} — ${mismatched.id}`
        : `${workspaceId} — not in Atlas's workspace list`,
    });
  }

  const listHint = (query: { isPending: boolean; isError: boolean }, what: string) =>
    query.isPending
      ? `Loading Atlas's ${what} list — only the saved value is offered until it arrives.`
      : query.isError
        ? `Atlas's ${what} list could not be loaded, so only the saved value is offered.`
        : undefined;

  return (
    <>
      <Field
        label="Worker"
        hint={
          listHint(workers, "worker") ??
          "Optional. Pins this node to one worker; Atlas re-checks the id when you validate."
        }
      >
        <Choose
          id="node-worker-id"
          value={workerId}
          options={workerOptions}
          onChange={(next) => onChange({ ...node, worker_id: next || undefined })}
        />
      </Field>

      <Field
        label="Workspace"
        // A mismatched pair is the mistake this whole panel exists to prevent, and the option
        // text alone cannot carry it: a native select truncates its closed label. Atlas refuses
        // the pair on save, so this is stated as the refusal it will become.
        error={
          belongsElsewhere
            ? `${belongsElsewhere.workspaceKey} lives on ${belongsElsewhere.workerName}, not the worker selected above. Atlas will refuse this pair — choose one of this worker's workspaces, or clear the worker.`
            : undefined
        }
        hint={
          listHint(workspaces, "workspace") ??
          (workerId
            ? offered.length === 0
              ? "The selected worker exposes no workspaces. Map one on the Workspaces page, or route by company instead."
              : "Optional. Only this worker's workspaces are offered — a workspace belongs to one worker."
            : "Optional. Choose a worker above to narrow this to that worker's directories.")
        }
      >
        <Choose
          id="node-workspace-id"
          value={workspaceId}
          options={workspaceOptions}
          onChange={(next) => onChange({ ...node, workspace_id: next || undefined })}
        />
      </Field>
    </>
  );
}

export interface NodeInspectorProps {
  node: GraphNode;
  graph: WorkflowGraph;
  issues: string[];
  onChange: (next: GraphNode) => void;
  onRename: (nextId: string) => { ok: boolean; reason?: string };
  onSetStart: () => void;
  onDelete: () => void;
  /** Creates an edge from this node to `targetId`, the keyboard-friendly alternative to dragging. */
  onConnect: (targetId: string) => void;
  deleteDisabled?: boolean;
}

export function NodeInspector({
  node,
  graph,
  issues,
  onChange,
  onRename,
  onSetStart,
  onDelete,
  onConnect,
  deleteDisabled = false,
}: NodeInspectorProps) {
  const presentation = NODE_PRESENTATION[node.type];
  const [draftId, setDraftId] = useState(node.id);
  const [renameError, setRenameError] = useState<string | undefined>(undefined);

  // The draft follows the selection: selecting a different node must not leave the previous
  // node's id sitting in the field, where the next blur would try to apply it.
  const [lastNodeId, setLastNodeId] = useState(node.id);
  if (lastNodeId !== node.id) {
    setLastNodeId(node.id);
    setDraftId(node.id);
    setRenameError(undefined);
  }

  const commitRename = () => {
    if (draftId === node.id) {
      setRenameError(undefined);
      return;
    }
    const result = onRename(draftId);
    if (result.ok) {
      setRenameError(undefined);
    } else {
      setRenameError(result.reason);
      setDraftId(node.id);
    }
  };

  const isAgent = node.type === "worker" || node.type === "manager";

  // The nodes this one may legally connect to, using the same rule the drag path enforces
  // (no self-loops, no duplicate edges). This is the keyboard route to building the graph.
  const connectTargets = graph.nodes.filter((candidate) =>
    isConnectionAllowed(graph, node.id, candidate.id),
  );

  return (
    <div className="flex h-full flex-col overflow-y-auto">
      <Section title={`${presentation.label} node`}>
        <Field
          label="Node id"
          hint="Referenced by edges, by the start field, and by loop guards. Renaming updates all of them at once."
          error={renameError}
        >
          <Input
            value={draftId}
            spellCheck={false}
            aria-invalid={renameError !== undefined || !isIdentifier(draftId)}
            onChange={(event) => setDraftId(event.target.value)}
            onBlur={commitRename}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
              if (event.key === "Escape") {
                setDraftId(node.id);
                setRenameError(undefined);
              }
            }}
            className="font-mono text-xs"
          />
          {!isIdentifier(draftId) ? (
            <p className="text-[11px] text-muted-foreground">
              Must match <code className="font-mono">{IDENTIFIER_PATTERN.source}</code>
            </p>
          ) : null}
        </Field>

        <div className="flex items-center justify-between rounded-md border border-border px-3 py-2">
          <div>
            <p className="text-xs font-medium text-foreground">Start node</p>
            <p className="text-[11px] text-muted-foreground">
              {graph.start === node.id
                ? "Runs begin here."
                : "Atlas begins every run at graph.start."}
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant={graph.start === node.id ? "secondary" : "outline"}
            disabled={graph.start === node.id}
            onClick={onSetStart}
          >
            {graph.start === node.id ? "Current" : "Make start"}
          </Button>
        </div>
      </Section>

      <Section title="Connections">
        <Field
          label="Connect to"
          hint="Adds an edge from this node. Choosing a target creates the edge and opens it — no drag needed. Dragging from the node's right handle still works."
        >
          {connectTargets.length > 0 ? (
            <Choose
              value=""
              options={[
                { value: "", label: "Choose a target node…" },
                ...connectTargets.map((candidate) => ({
                  value: candidate.id,
                  label: candidate.id,
                })),
              ]}
              onChange={(target) => {
                if (target) onConnect(target);
              }}
            />
          ) : (
            <p className="text-[11px] text-muted-foreground">
              No available targets — this node already connects to every other node, or there is
              nowhere left to connect.
            </p>
          )}
        </Field>
      </Section>

      {issues.length > 0 ? (
        <Section title="Problems">
          <ul className="space-y-1.5">
            {issues.map((issue, index) => (
              <li key={`${index}:${issue}`} className="text-xs text-destructive">
                {issue}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {isAgent ? (
        <>
          <Section title="Prompt">
            <Field
              label="Prompt"
              hint="Atlas substitutes {input.x}, {artifact.key}, {run.x}, {node.x}, and {job.x}."
            >
              <Textarea
                value={node.prompt ?? ""}
                rows={5}
                onChange={(event) => onChange({ ...node, prompt: event.target.value })}
                className="font-mono text-xs"
              />
            </Field>

            {node.type === "manager" ? (
              <p className="rounded-md border border-border bg-secondary/30 px-3 py-2 text-[11px] text-muted-foreground">
                A manager always declares{" "}
                <code className="font-mono">schema: manager_decision_v1</code> — Atlas requires it,
                and every edge leaving this node must use the <code>manager_selected</code>{" "}
                condition naming that edge&apos;s own target.
              </p>
            ) : null}
          </Section>

          <DetailsSection title="Routing (advanced)">
            <AgentRoutingFields node={node} onChange={onChange} />

            <Field
              label="Role"
              hint="Routes to any worker with this role or tag when no id is set."
            >
              <Input
                value={node.role ?? ""}
                onChange={(event) => onChange({ ...node, role: event.target.value || undefined })}
                className="text-xs"
              />
            </Field>

            <div className="grid grid-cols-2 gap-3">
              <Field label="Model">
                <Input
                  value={node.model ?? ""}
                  onChange={(event) =>
                    onChange({ ...node, model: event.target.value || undefined })
                  }
                  className="text-xs"
                />
              </Field>
              <Field
                label="Workspace company"
                hint="Routing hint used when no workspace id is set."
              >
                <Input
                  value={node.company ?? ""}
                  onChange={(event) =>
                    onChange({ ...node, company: event.target.value || undefined })
                  }
                  className="text-xs"
                />
              </Field>
            </div>

            <Field label="Tags" hint="Comma separated.">
              <Input
                value={listToText(node.tags)}
                onChange={(event) => {
                  const tags = textToList(event.target.value);
                  onChange({ ...node, tags: tags.length > 0 ? tags : undefined });
                }}
                className="text-xs"
              />
            </Field>
          </DetailsSection>

          <Section title="Execution & budget">
            <div className="grid grid-cols-2 gap-3">
              <Field label="Execution">
                <Choose
                  value={node.execution ?? "stream"}
                  options={EXECUTION_MODES.map((mode) => ({ value: mode, label: mode }))}
                  onChange={(execution) => onChange({ ...node, execution })}
                />
              </Field>
              <Field label="Budget units" hint="Whole number, 1 or more.">
                <Input
                  inputMode="numeric"
                  value={node.budget_units === undefined ? "" : String(node.budget_units)}
                  onChange={(event) =>
                    onChange({ ...node, budget_units: optionalNumber(event.target.value) })
                  }
                  className="text-xs"
                />
              </Field>
            </div>

            {node.type === "worker" ? (
              <>
                <Field
                  label="Output artifact key"
                  hint="A worker produces exactly one artifact. Other nodes reference it by this key."
                >
                  <Input
                    value={node.outputs?.[0] ?? ""}
                    spellCheck={false}
                    onChange={(event) => {
                      const key = event.target.value.trim();
                      onChange({ ...node, outputs: key === "" ? undefined : [key] });
                    }}
                    className="font-mono text-xs"
                  />
                </Field>
                {/*
                  A separate control, never a side effect of setting the key. Atlas acts on this
                  flag: `atlas/workflows.py:1669` does an unguarded `json.loads` of the worker's
                  reply when it is `json`, so flipping it on behind the user's back turns a worker
                  that answers in prose into a run-time failure they were never warned about.
                */}
                <Field
                  label="Output format"
                  hint="Atlas parses the worker's reply as JSON when this is json, and stores it as text otherwise."
                >
                  <Choose
                    value={node.output_format ?? "text"}
                    options={[
                      { value: "text" as const, label: "text" },
                      { value: "json" as const, label: "json" },
                    ]}
                    onChange={(format) =>
                      onChange({ ...node, output_format: format === "json" ? "json" : undefined })
                    }
                  />
                </Field>
              </>
            ) : null}

            <Field
              label="Collect files"
              hint="Comma-separated relative glob patterns collected after the job. No absolute paths, no '..'."
            >
              <Input
                value={listToText(node.collect_files)}
                spellCheck={false}
                onChange={(event) => {
                  const files = textToList(event.target.value);
                  onChange({ ...node, collect_files: files.length > 0 ? files : undefined });
                }}
                className="font-mono text-xs"
              />
            </Field>
          </Section>
        </>
      ) : null}

      {node.type === "join" ? (
        <Section title="Wait for branches">
          <Field
            label="Mode"
            hint="all waits for every upstream branch; any continues on the first; quorum waits for a count."
          >
            <Choose
              value={node.mode}
              options={JOIN_MODES.map((mode) => ({
                value: mode,
                label:
                  mode === "all"
                    ? "All branches"
                    : mode === "any"
                      ? "Any branch"
                      : "A set number of branches",
              }))}
              onChange={(mode) =>
                onChange(
                  mode === "quorum"
                    ? { ...node, mode, quorum: node.quorum ?? 1 }
                    : { id: node.id, type: "join", mode },
                )
              }
            />
          </Field>
          {node.mode === "quorum" ? (
            <Field
              label="Quorum"
              hint={`Whole number, at least 1, at most the ${counted(
                new Set(graph.edges.filter((e) => e.to === node.id).map((e) => e.from)).size,
                "distinct upstream node",
              )} feeding this join.`}
            >
              <Input
                inputMode="numeric"
                value={node.quorum === undefined ? "" : String(node.quorum)}
                onChange={(event) =>
                  onChange({ ...node, quorum: optionalNumber(event.target.value) ?? 1 })
                }
                className="text-xs"
              />
            </Field>
          ) : null}
        </Section>
      ) : null}

      {node.type === "human_gate" ? <HumanGateFields node={node} onChange={onChange} /> : null}

      <Section title="Danger">
        <Button
          type="button"
          variant="destructive"
          size="sm"
          className="w-full"
          disabled={deleteDisabled}
          title={
            deleteDisabled
              ? "Choose a different start node before deleting this one."
              : "Delete this node and its related edges."
          }
          onClick={onDelete}
        >
          Delete node
        </Button>
        <p className="text-[11px] text-muted-foreground">
          {deleteDisabled
            ? "This is the start node. Make another node the start before deleting it."
            : "Every touching edge, and any loop guard that counts this node, is removed with it."}
        </p>
      </Section>
    </div>
  );
}

function HumanGateFields({
  node,
  onChange,
}: {
  node: HumanGateNode;
  onChange: (next: GraphNode) => void;
}) {
  const choices = node.choices ?? [];
  const sectionTitle = choices.length > 0 ? "Ask for a choice" : "Request approval";

  return (
    <Section title={sectionTitle}>
      <Field label="Label" hint="What the person deciding sees.">
        <Input
          value={node.label ?? ""}
          onChange={(event) => onChange({ ...node, label: event.target.value || undefined })}
          className="text-xs"
        />
      </Field>
      <Field label="Reason" hint="Why the run is pausing here.">
        <Textarea
          value={node.reason ?? ""}
          rows={3}
          onChange={(event) => onChange({ ...node, reason: event.target.value || undefined })}
          className="text-xs"
        />
      </Field>

      <GateApproverFields node={node} onChange={onChange} />

      {/*
        Atlas has no gate timeout: a gate waits indefinitely. The scaffold offered a field for
        it; saying so plainly is better than a field that quietly does nothing.
      */}
      <p className="rounded-md border border-border bg-secondary/30 px-3 py-2 text-[11px] text-muted-foreground">
        Atlas has no gate timeout: the run waits until someone decides, and the policy&apos;s{" "}
        <code className="font-mono">max_minutes</code> does not count that wait.
      </p>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label className="text-xs font-medium text-foreground">Choices</Label>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() =>
              onChange({
                ...node,
                choices: [...choices, { id: `choice_${choices.length + 1}`, label: "New choice" }],
              })
            }
          >
            Add choice
          </Button>
        </div>
        <p className="text-[11px] text-muted-foreground">
          With choices, every outgoing edge must carry a <code>human_selected</code> condition
          naming one of them. With none, the gate is a plain approve or reject.
        </p>
        {choices.map((choice, index) => (
          <div key={index} className="flex gap-2">
            <Input
              value={choice.id}
              spellCheck={false}
              aria-label={`Choice ${index + 1} id`}
              onChange={(event) => {
                const next = [...choices];
                next[index] = { ...choice, id: event.target.value };
                onChange({ ...node, choices: next });
              }}
              className="font-mono text-xs"
            />
            <Input
              value={choice.label}
              aria-label={`Choice ${index + 1} label`}
              onChange={(event) => {
                const next = [...choices];
                next[index] = { ...choice, label: event.target.value };
                onChange({ ...node, choices: next });
              }}
              className="text-xs"
            />
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={`Remove choice ${index + 1}`}
              onClick={() => {
                const next = choices.filter((_, i) => i !== index);
                onChange({ ...node, choices: next.length > 0 ? next : undefined });
              }}
            >
              ×
            </Button>
          </div>
        ))}
      </div>
    </Section>
  );
}

/**
 * Splits the users field: one username per line, trimmed, blanks dropped. Not commas: Atlas
 * allows a comma inside a username.
 */
function parseApproverUsers(text: string): string[] {
  return text
    .split("\n")
    .map((user) => user.trim())
    .filter((user) => user.length > 0);
}

/**
 * The gate's Atlas G1 `approvers` (ADR 0003). Atlas resolves the names and roles when the gate
 * is reached and alone decides who is eligible; this only writes the selectors.
 */
function GateApproverFields({
  node,
  onChange,
}: {
  node: HumanGateNode;
  onChange: (next: GraphNode) => void;
}) {
  const approvers = node.approvers;
  const restricted = approvers !== undefined;
  const modelUsers = approvers?.users ?? [];
  const modelKey = JSON.stringify(modelUsers);
  // The raw text, tagged with the list it produced. Undo, redo or turning the restriction off
  // and on replaces the list from outside this field: follow it once per change. Comparing the
  // tag, not a re-parse of the text, keeps this from looping on a stored name the parser would
  // not reproduce (a padded name from before G1, say).
  const [users, setUsers] = useState({ key: modelKey, text: modelUsers.join("\n") });
  if (users.key !== modelKey) setUsers({ key: modelKey, text: modelUsers.join("\n") });
  const restrictId = useId();
  const restrictHintId = useId();
  const excludeId = useId();
  const excludeHintId = useId();
  const update = (next: GateApprovers | undefined) => onChange({ ...node, approvers: next });
  const roles = approvers?.roles ?? [];

  return (
    <div className="space-y-3 rounded-md border border-border p-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <Label htmlFor={restrictId} className="flex flex-wrap items-baseline gap-x-2 text-xs">
            Restrict who decides
            <code className="font-mono text-[10px] font-normal text-muted-foreground">
              approvers
            </code>
          </Label>
          <p id={restrictHintId} className="text-[11px] text-muted-foreground">
            {restricted
              ? "Only the roles and users below may decide. An admin outside them can decide only as a reasoned override."
              : "Off: anyone with the approvals.decide permission can decide this gate."}
          </p>
        </div>
        <Switch
          id={restrictId}
          aria-describedby={restrictHintId}
          checked={restricted}
          onCheckedChange={(checked) =>
            update(checked ? { roles: ["approver"], exclude_requester: true } : undefined)
          }
        />
      </div>

      {restricted ? (
        <>
          <fieldset className="space-y-1.5">
            <legend className="text-xs font-medium text-foreground">Roles</legend>
            {GATE_APPROVER_ROLES.map((role) => (
              <label key={role} className="flex items-center gap-2 text-xs">
                <Checkbox
                  checked={roles.includes(role)}
                  onCheckedChange={(checked) => {
                    const next =
                      checked === true
                        ? [...roles.filter((r) => r !== role), role]
                        : roles.filter((r) => r !== role);
                    update({ ...approvers, roles: next.length > 0 ? next : undefined });
                  }}
                />
                {roleLabel(role)}
              </label>
            ))}
          </fieldset>

          <Field
            label="Users"
            code="users"
            hint="One exact Atlas username per line. Atlas checks that each known account may decide; that every name exists and is active, it checks for an active workflow, on Check against Atlas and on pack import."
          >
            <Textarea
              value={users.text}
              rows={3}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => {
                const next = parseApproverUsers(event.target.value);
                setUsers({ key: JSON.stringify(next), text: event.target.value });
                update({ ...approvers, users: next.length > 0 ? next : undefined });
              }}
              className="font-mono text-xs"
            />
          </Field>

          <div className="flex items-center justify-between gap-3">
            <div>
              <Label htmlFor={excludeId} className="flex flex-wrap items-baseline gap-x-2 text-xs">
                Exclude the requester
                <code className="font-mono text-[10px] font-normal text-muted-foreground">
                  exclude_requester
                </code>
              </Label>
              <p id={excludeHintId} className="text-[11px] text-muted-foreground">
                Whoever started the run, including by firing its trigger here or through the API,
                cannot decide or override this gate. A gate that guards a worker requiring a human
                gate needs this.
              </p>
            </div>
            <Switch
              id={excludeId}
              aria-describedby={excludeHintId}
              checked={approvers.exclude_requester === true}
              onCheckedChange={(checked) => update({ ...approvers, exclude_requester: checked })}
            />
          </div>
        </>
      ) : null}
    </div>
  );
}

const CONDITION_LABELS: Record<ConditionType, string> = {
  always: "Always",
  artifact_equals: "Artifact equals a value",
  artifact_in: "Artifact is one of",
  manager_selected: "Manager selected this path",
  human_selected: "Person chose this option",
  max_iterations_below: "Node has run fewer than N times",
};

/**
 * The condition types this edge may legally use, given what its source node is.
 *
 * Atlas enforces the constraint in both directions: an edge leaving a manager *must* be
 * `manager_selected` and nothing else may be, and a gate that declares choices routes only by
 * `human_selected`. Offering the illegal options and rejecting them afterwards would be a worse
 * version of the same rule.
 */
function allowedConditions(
  source: GraphNode | undefined,
  sourceHasChoices: boolean,
): ConditionType[] {
  if (source?.type === "manager") return ["manager_selected"];
  if (source?.type === "human_gate" && sourceHasChoices) return ["human_selected"];
  return CONDITION_TYPES.filter((type) => type !== "manager_selected" && type !== "human_selected");
}

/** A fresh condition of the requested type, seeded so it is valid the moment it is chosen. */
function defaultCondition(
  type: ConditionType,
  edge: GraphEdge,
  source: GraphNode | undefined,
): GraphCondition {
  switch (type) {
    case "always":
      return { type: "always" };
    case "artifact_equals":
      return { type: "artifact_equals", artifact: "", value: "" };
    case "artifact_in":
      return { type: "artifact_in", artifact: "", values: [""] };
    case "manager_selected":
      // Atlas requires the target to be the edge's own target, so there is nothing to choose.
      return { type: "manager_selected", target: edge.to };
    case "human_selected":
      return {
        type: "human_selected",
        choice: source?.type === "human_gate" ? (source.choices?.[0]?.id ?? "") : "",
      };
    case "max_iterations_below":
      return { type: "max_iterations_below", node: edge.from, max: 3 };
  }
}

function parseJsonish(raw: string): JsonValue {
  // Atlas compares an artifact value structurally, so `true`, `3`, and `"ready"` are different
  // comparisons. Accepting JSON when it parses and a plain string otherwise lets an operator
  // write the common case without quotes and the exact case with them.
  try {
    return JSON.parse(raw) as JsonValue;
  } catch {
    return raw;
  }
}

export interface EdgeInspectorProps {
  edge: GraphEdge;
  edgeIndex: number;
  graph: WorkflowGraph;
  policy: WorkflowPolicy;
  issues: string[];
  onChange: (next: GraphEdge) => void;
  onDelete: () => void;
}

export function EdgeInspector({
  edge,
  edgeIndex,
  graph,
  policy,
  issues,
  onChange,
  onDelete,
}: EdgeInspectorProps) {
  const source = graph.nodes.find((node) => node.id === edge.from);
  const sourceChoices = source?.type === "human_gate" ? (source.choices ?? []) : [];
  const allowed = allowedConditions(source, sourceChoices.length > 0);
  const condition = edge.condition;
  const needsLoopGuard = edgeIsInCycle(graph, edgeIndex) && !hasLoopGuard(graph, policy);

  return (
    <div className="flex h-full flex-col overflow-y-auto">
      <Section title="Edge">
        <p className="font-mono text-xs text-foreground">
          {edge.from} <span className="text-muted-foreground">→</span> {edge.to}
        </p>
        <p className="text-[11px] text-muted-foreground">
          Shown on the canvas as{" "}
          <span className="font-mono text-foreground">{describeCondition(condition)}</span>. That
          caption is derived from the condition and stored nowhere — Atlas edges have no label.
        </p>
      </Section>

      {issues.length > 0 ? (
        <Section title="Problems">
          <ul className="space-y-1.5">
            {issues.map((issue, index) => (
              <li key={`${index}:${issue}`} className="text-xs text-destructive">
                {issue}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {needsLoopGuard ? (
        <Section title="Loop guard required">
          <p role="alert" className="text-xs leading-relaxed text-warning">
            This connection closes a cycle. Atlas will reject it until you either set{" "}
            <code className="font-mono">policy.max_iterations</code> or change this edge&apos;s
            condition to <code className="font-mono">max_iterations_below</code>.
          </p>
        </Section>
      ) : null}

      <Section title="Condition">
        <Field
          label="Type"
          hint={
            source?.type === "manager"
              ? "An edge from a manager can only be manager_selected."
              : sourceChoices.length > 0
                ? "An edge from a gate with choices can only be human_selected."
                : "Atlas schedules every outgoing edge whose condition matches. If none matches, nothing runs."
          }
        >
          <Choose
            value={condition.type}
            options={allowed.map((type) => ({ value: type, label: CONDITION_LABELS[type] }))}
            onChange={(type) =>
              onChange({ ...edge, condition: defaultCondition(type, edge, source) })
            }
          />
        </Field>

        {condition.type === "artifact_equals" || condition.type === "artifact_in" ? (
          <>
            <Field label="Artifact key" hint="The output key of an upstream worker node.">
              <Input
                value={condition.artifact}
                spellCheck={false}
                onChange={(event) =>
                  onChange({ ...edge, condition: { ...condition, artifact: event.target.value } })
                }
                className="font-mono text-xs"
              />
            </Field>
            <Field label="Path" hint="Optional. A dotted path inside the artifact's JSON.">
              <Input
                value={condition.path ?? ""}
                spellCheck={false}
                onChange={(event) =>
                  onChange({
                    ...edge,
                    condition: { ...condition, path: event.target.value || undefined },
                  })
                }
                className="font-mono text-xs"
              />
            </Field>
          </>
        ) : null}

        {condition.type === "artifact_equals" ? (
          <Field label="Equals" hint="Written as JSON when it parses, otherwise as plain text.">
            <Input
              value={
                typeof condition.value === "string"
                  ? condition.value
                  : JSON.stringify(condition.value)
              }
              onChange={(event) =>
                onChange({
                  ...edge,
                  condition: { ...condition, value: parseJsonish(event.target.value) },
                })
              }
              className="font-mono text-xs"
            />
          </Field>
        ) : null}

        {condition.type === "artifact_in" ? (
          <Field
            label="One of"
            hint="One value per line, each read as JSON when it parses. Lines rather than commas, so a value containing a comma survives a round trip."
          >
            <Textarea
              rows={4}
              value={condition.values
                .map((value) => (typeof value === "string" ? value : JSON.stringify(value)))
                .join("\n")}
              onChange={(event) =>
                onChange({
                  ...edge,
                  condition: {
                    ...condition,
                    values: event.target.value
                      .split("\n")
                      .map((line) => line.trim())
                      .filter((line) => line.length > 0)
                      .map(parseJsonish),
                  },
                })
              }
              className="font-mono text-xs"
            />
          </Field>
        ) : null}

        {condition.type === "manager_selected" ? (
          <p className="rounded-md border border-border bg-secondary/30 px-3 py-2 text-[11px] text-muted-foreground">
            The target is always this edge&apos;s own target,{" "}
            <span className="font-mono text-foreground">{edge.to}</span>. Atlas rejects any other
            value, so it follows the edge automatically.
          </p>
        ) : null}

        {condition.type === "human_selected" ? (
          <Field label="Choice" hint="Must be one the source gate declares.">
            {sourceChoices.length > 0 ? (
              <Choose
                value={condition.choice}
                options={sourceChoices.map((choice) => ({
                  value: choice.id,
                  label: `${choice.label} (${choice.id})`,
                }))}
                onChange={(choice) => onChange({ ...edge, condition: { ...condition, choice } })}
              />
            ) : (
              <p className="text-xs text-destructive">
                The source gate declares no choices. Add one there first.
              </p>
            )}
          </Field>
        ) : null}

        {condition.type === "max_iterations_below" ? (
          <>
            <Field
              label="Counted node"
              hint="The edge is taken only while this node has run fewer than the limit."
            >
              <Choose
                value={condition.node}
                options={graph.nodes.map((node) => ({ value: node.id, label: node.id }))}
                onChange={(node) => onChange({ ...edge, condition: { ...condition, node } })}
              />
            </Field>
            <Field label="Maximum runs" hint="Whole number, at least 1.">
              <Input
                inputMode="numeric"
                value={String(condition.max)}
                onChange={(event) =>
                  onChange({
                    ...edge,
                    condition: { ...condition, max: optionalNumber(event.target.value) ?? 1 },
                  })
                }
                className="text-xs"
              />
            </Field>
          </>
        ) : null}
      </Section>

      <Section title="File handoff">
        <Field
          label="Push files"
          hint={
            policy.file_handoff === true
              ? "Comma-separated artifact-key globs copied into the target worker before its job."
              : "Enable file_handoff in workflow settings before configuring files for this edge."
          }
        >
          <Input
            value={listToText(edge.push_files)}
            spellCheck={false}
            disabled={policy.file_handoff !== true}
            onChange={(event) => {
              const files = textToList(event.target.value);
              onChange({ ...edge, push_files: files.length > 0 ? files : undefined });
            }}
            className="font-mono text-xs"
          />
        </Field>
        {(edge.push_files?.length ?? 0) > 0 && policy.file_handoff !== true ? (
          <p className="text-xs text-destructive">
            Atlas rejects this unless <code className="font-mono">file_handoff</code> is on in the
            policy.
          </p>
        ) : null}
      </Section>

      <Section title="Danger">
        <Button type="button" variant="destructive" size="sm" className="w-full" onClick={onDelete}>
          Delete edge
        </Button>
      </Section>
    </div>
  );
}

export interface PolicyPanelProps {
  policy: WorkflowPolicy;
  issues: string[];
  onChange: (next: WorkflowPolicy) => void;
  defaultReply: WorkflowDefaultReply;
  onDefaultReplyChange: (next: WorkflowDefaultReply) => void;
  /** Non-blocking cost suggestions; see `workflowAdvisories`. */
  advisories?: WorkflowAdvisory[];
  onSelectNode?: (nodeId: string) => void;
  /** Absent while a workflow is unsaved: Atlas resolves the webhook from the STORED policy. */
  workflowId?: string;
}

const POLICY_HINTS: Record<string, string> = {
  max_jobs: "Total jobs a single run may create.",
  max_iterations: "Guards a graph cycle. Setting this is one of the two ways to allow a loop.",
  max_attempts_per_node: "How many times Atlas retries one node before failing it.",
  max_minutes: "Wall-clock budget for the whole run.",
  requires_human_after_iterations: "Pauses for a human once a run has iterated this many times.",
  max_budget_units: "Total budget units the run may consume.",
};

/**
 * A human reading of each Atlas policy field, shown alongside the field name itself.
 *
 * The panel used to label eight controls with their raw snake_case keys, which asks every
 * operator — and every external tenant — to parse an API schema to fill in a form. The keys are
 * still there in mono, because Atlas's own validation errors name them and hiding them would
 * make a rejection unreadable.
 */
const POLICY_LABELS: Record<string, string> = {
  max_jobs: "Maximum jobs",
  max_iterations: "Maximum loop iterations",
  max_attempts_per_node: "Retries per node",
  max_minutes: "Time budget",
  requires_human_after_iterations: "Pause for a human after",
  max_budget_units: "Budget units",
  stop_on_first_failure: "Stop the run on the first failure",
  file_handoff: "Allow nodes to hand files onward",
  allowed_worker_ids: "Allowed workers",
  allowed_workspace_ids: "Allowed workspaces",
};

export function PolicyPanel({
  policy,
  issues,
  onChange,
  defaultReply,
  onDefaultReplyChange,
  advisories = [],
  onSelectNode,
  workflowId,
}: PolicyPanelProps) {
  const replyMode =
    defaultReply === null
      ? "clear"
      : defaultReply === undefined
        ? "absent"
        : defaultReply.mode === "webhook"
          ? "webhook"
          : "none";

  const setReplyMode = (mode: string) => {
    if (mode === "absent") return onDefaultReplyChange(undefined);
    if (mode === "clear") return onDefaultReplyChange(null);
    const current = defaultReply && typeof defaultReply === "object" ? defaultReply : {};
    onDefaultReplyChange({ ...current, mode });
  };

  return (
    <div className="flex h-full flex-col overflow-y-auto">
      {issues.length > 0 ? (
        <Section title="Problems">
          <ul className="space-y-1.5">
            {issues.map((issue, index) => (
              <li key={`${index}:${issue}`} className="text-xs text-destructive">
                {issue}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      <Section title="Default reply">
        <Field
          label="Workflow reply"
          hint="Atlas inherits this callback only when a run has no _meta.reply override. Unknown extension keys are preserved."
        >
          <select
            aria-label="Workflow default reply mode"
            value={replyMode}
            onChange={(event) => setReplyMode(event.target.value)}
            className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
          >
            <option value="absent">Absent — inherit nothing</option>
            <option value="none">Explicit none</option>
            <option value="webhook">Webhook</option>
            <option value="clear">Clear stored value (null)</option>
          </select>
        </Field>
        {replyMode === "webhook" ? (
          <>
            <Field
              label="Callback URL"
              hint="Atlas enforces the outbound allowlist at save and run time."
            >
              <Input
                value={
                  typeof defaultReply?.callback_url === "string" ? defaultReply.callback_url : ""
                }
                onChange={(event) =>
                  onDefaultReplyChange({
                    ...(defaultReply ?? {}),
                    mode: "webhook",
                    callback_url: event.target.value,
                  })
                }
                placeholder="https://example.test/callback"
                className="font-mono text-xs"
              />
            </Field>
            <Field
              label="Correlation id"
              hint="Optional value copied into the inherited reply metadata."
            >
              <Input
                value={
                  typeof defaultReply?.correlation_id === "string"
                    ? defaultReply.correlation_id
                    : ""
                }
                onChange={(event) =>
                  onDefaultReplyChange({
                    ...(defaultReply ?? {}),
                    mode: "webhook",
                    ...(event.target.value ? { correlation_id: event.target.value } : {}),
                  })
                }
                className="font-mono text-xs"
              />
            </Field>
          </>
        ) : null}
      </Section>

      {advisories.length > 0 ? (
        <Section title="Suggestions">
          {/* Separate from Problems on purpose: these run fine. Neutral surface and a non-status
              icon keep them out of the error vocabulary — amber and red are reserved for states
              Atlas reported. */}
          <p className="text-[11px] text-muted-foreground">
            {counted(advisories.length, "cheaper shape", "cheaper shapes")} for this graph. Atlas
            runs it either way; nothing here blocks a save.
          </p>
          <ul className="space-y-2">
            {advisories.map((advisory) => (
              <li
                key={`${advisory.nodeId}:${advisory.title}`}
                className="rounded-md border border-border bg-secondary/20 p-2.5"
              >
                <p className="flex items-baseline gap-2 text-xs font-medium text-foreground">
                  <Lightbulb className="size-3 shrink-0 translate-y-0.5" aria-hidden="true" />
                  <span>{advisory.title}</span>
                </p>
                <p className="mt-1 pl-5 text-[11px] leading-relaxed text-muted-foreground">
                  {advisory.detail}
                </p>
                <div className="mt-1.5 pl-5">
                  <button
                    type="button"
                    onClick={() => onSelectNode?.(advisory.nodeId)}
                    className="rounded font-mono text-[10px] tracking-wide text-primary underline-offset-4 hover:underline focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    {advisory.nodeId}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      <Section title="Approval reminders">
        <p className="text-[11px] text-muted-foreground">
          Atlas notifies once each time a pending approval passes a step below. Leave both blank to
          use this deployment&apos;s configured defaults — they live in Atlas&apos;s environment, so
          this panel cannot read or show them.
        </p>
        <Field
          label="Reminder webhook"
          code="approval_webhook_url"
          hint="Atlas POSTs a signed approval_overdue event here. It must pass Atlas's outbound allowlist, which is checked when the event is sent, not here."
          error={policyFieldError(issues, "approval_webhook_url")}
        >
          <Input
            value={policy.approval_webhook_url ?? ""}
            onChange={(event) =>
              onChange({ ...policy, approval_webhook_url: event.target.value.trim() || undefined })
            }
            placeholder="https://relay.example.test/atlas/approval-overdue"
            className="font-mono text-xs"
          />
        </Field>
        <Field
          label="Escalation steps"
          code="approval_overdue_hours"
          hint="Hours, increasing, separated by commas. Business days are the receiver's to compute — leave room for a weekend."
          error={policyFieldError(issues, "approval_overdue_hours")}
        >
          <HoursInput
            value={policy.approval_overdue_hours}
            onChange={(next) => onChange({ ...policy, approval_overdue_hours: next })}
            placeholder="72, 168"
          />
        </Field>
        <EscalationLadder
          hours={policy.approval_overdue_hours}
          hasWebhook={Boolean(policy.approval_webhook_url)}
        />
        {workflowId ? <TestWebhookAction workflowId={workflowId} /> : null}
      </Section>

      <Section title="Limits">
        <p className="text-[11px] text-muted-foreground">
          Every limit is optional; leaving one blank means Atlas applies its own default. Each is a
          whole number within the range Atlas enforces.
        </p>
        {Object.entries(POLICY_LIMITS).map(([key, maximum]) => (
          <Field
            key={key}
            label={POLICY_LABELS[key] ?? key}
            code={key}
            hint={`${POLICY_HINTS[key] ?? ""} 1 to ${maximum}.`}
          >
            <Input
              inputMode="numeric"
              value={
                (policy as Record<string, unknown>)[key] === undefined
                  ? ""
                  : String((policy as Record<string, unknown>)[key])
              }
              onChange={(event) =>
                onChange({ ...policy, [key]: optionalNumber(event.target.value) })
              }
              className="text-xs"
            />
          </Field>
        ))}
      </Section>

      <Section title="Switches">
        <div className="flex items-center justify-between">
          <div className="pr-3">
            <p className="flex flex-wrap items-baseline gap-x-2 text-xs font-medium text-foreground">
              {POLICY_LABELS.stop_on_first_failure}
              <code className="font-mono text-[10px] font-normal tracking-wide text-muted-foreground">
                stop_on_first_failure
              </code>
            </p>
            <p className="text-[11px] text-muted-foreground">
              Off, a failed node stops only its own branch and the rest of the run continues.
            </p>
          </div>
          {/*
            `checked` is stored as-is rather than collapsed to undefined when false: Atlas
            persists an explicit `false`, so dropping the key would rewrite a stored policy on a
            toggle round trip and show the workflow as dirty for no visible reason.
          */}
          <Switch
            checked={policy.stop_on_first_failure === true}
            onCheckedChange={(checked) => onChange({ ...policy, stop_on_first_failure: checked })}
          />
        </div>
        <div className="flex items-center justify-between">
          <div className="pr-3">
            <p className="flex flex-wrap items-baseline gap-x-2 text-xs font-medium text-foreground">
              {POLICY_LABELS.file_handoff}
              <code className="font-mono text-[10px] font-normal tracking-wide text-muted-foreground">
                file_handoff
              </code>
            </p>
            <p className="text-[11px] text-muted-foreground">
              Required before any edge may push files to the next worker.
            </p>
          </div>
          <Switch
            checked={policy.file_handoff === true}
            onCheckedChange={(checked) =>
              onChange({ ...policy, file_handoff: checked || undefined })
            }
          />
        </div>
      </Section>

      <DetailsSection title="Allow lists">
        <p className="text-[11px] text-muted-foreground">
          Comma-separated Atlas ids. When set, every node must resolve inside them — Atlas checks
          that when you validate against the server.
        </p>
        <Field label={POLICY_LABELS.allowed_worker_ids} code="allowed_worker_ids">
          <Input
            value={listToText(policy.allowed_worker_ids)}
            spellCheck={false}
            onChange={(event) => {
              const ids = textToList(event.target.value);
              onChange({ ...policy, allowed_worker_ids: ids.length > 0 ? ids : undefined });
            }}
            className="font-mono text-xs"
          />
        </Field>
        <Field label={POLICY_LABELS.allowed_workspace_ids} code="allowed_workspace_ids">
          <Input
            value={listToText(policy.allowed_workspace_ids)}
            spellCheck={false}
            onChange={(event) => {
              const ids = textToList(event.target.value);
              onChange({ ...policy, allowed_workspace_ids: ids.length > 0 ? ids : undefined });
            }}
            className="font-mono text-xs"
          />
        </Field>
      </DetailsSection>
    </div>
  );
}
