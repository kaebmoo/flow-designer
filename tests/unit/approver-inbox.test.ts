/**
 * Governance-proof U1: the pieces of the approver inbox that hold logic of their own — the
 * pre-G1/G1 receipt rule, the trigger receipt, the approver role, the navigation offer, the
 * admin-override reason rule and the inbox age.
 */

import { describe, expect, it } from "vitest";

import {
  OVERRIDE_REASON_MAX,
  parseEligibleFilter,
  parseOverrideInput,
  parseOverrideReason,
} from "@/lib/approval-override";
import { describeAge } from "@/lib/atlas-dates";
import { describeReceipt, roleLabel, toApprovalView, toRunView } from "@/lib/atlas-mappers";
import {
  isAtlasRole,
  isAtlasUser,
  type AtlasApproval,
  type AtlasWorkflowRun,
} from "@/lib/atlas-types";
import { canSeeDestination } from "@/lib/nav-access";
import { scanUnstaffedApprovals } from "@/lib/unstaffed-scan";
import type { AtlasWorkflowEvent, AtlasWorkflowEventPage } from "@/lib/atlas-types";

const preG1: AtlasApproval = {
  id: "apr_1",
  run_id: "wfr_1",
  workflow_node_id: "wfn_1",
  node_key: "review",
  approval_key: "review",
  label: "Legal review",
  reason: "",
  choices: [],
  selected_choice: null,
  state: "approved",
  created_at: "2026-12-01T09:00:00Z",
  decided_at: "2026-12-01T09:05:00Z",
  updated_at: "2026-12-01T09:05:00Z",
};

const run: AtlasWorkflowRun = {
  id: "wfr_1",
  workflow_definition_id: "wfd_1",
  name: "Contract",
  state: "waiting_for_human",
  input: {},
  current_nodes: ["review"],
  counters: {},
  error: null,
  created_at: "2026-12-01T09:00:00Z",
  started_at: "2026-12-01T09:00:00Z",
  finished_at: null,
  updated_at: "2026-12-01T09:00:00Z",
  graph_snapshot: null,
  policy_snapshot: null,
};

describe("decision receipt", () => {
  it("is absent on a pre-G1 row, which is how the client tells the two Atlases apart", () => {
    const view = toApprovalView(preG1);
    expect(view.receipt).toBeNull();
    expect(view.runId).toBe("wfr_1");
    expect(describeReceipt(view.receipt)).toBeNull();
  });

  it("is present but empty on a pending G1 row (keys sent as null)", () => {
    const view = toApprovalView({
      ...preG1,
      state: "pending",
      decided_by: null,
      decided_by_username: null,
      decided_via: null,
    });
    expect(view.receipt).toEqual({ id: null, username: null, method: null });
    expect(describeReceipt(view.receipt)).toBeNull();
  });

  it("names the decider and the method Atlas recorded", () => {
    const eligible = toApprovalView({
      ...preG1,
      decided_by: "usr_a",
      decided_by_username: "alice",
      decided_via: "eligible",
    });
    expect(describeReceipt(eligible.receipt)).toBe("alice · eligible approver");
    // The ID is kept: usernames can be recycled, account IDs cannot.
    expect(eligible.receipt?.id).toBe("usr_a");

    const override = toApprovalView({
      ...preG1,
      decided_by: "usr_b",
      decided_by_username: "bob",
      decided_via: "admin_override",
    });
    expect(describeReceipt(override.receipt)).toBe("bob · admin override");
  });

  it("says an ID-less legacy decision had no account, and drops an unknown method", () => {
    const legacy = toApprovalView({
      ...preG1,
      decided_by: null,
      decided_by_username: null,
      decided_via: "legacy",
    });
    expect(describeReceipt(legacy.receipt)).toMatch(/without an account .* pre-assignment rule$/);

    const unknown = toApprovalView({
      ...preG1,
      decided_via: "telepathy" as unknown as "eligible",
    });
    expect(unknown.receipt?.method).toBeNull();
  });
});

describe("trigger receipt", () => {
  it("is null on a direct run and on malformed provenance", () => {
    expect(toRunView(run).trigger).toBeNull();
    expect(
      toRunView({ ...run, trigger: { id: "", created_by: null, created_by_username: null } })
        .trigger,
    ).toBeNull();
  });

  it("keeps the creation-time username, or null for an ID-less creator", () => {
    expect(
      toRunView({
        ...run,
        trigger: { id: "wtr_1", created_by: "usr_a", created_by_username: "alice" },
      }).trigger,
    ).toEqual({ id: "wtr_1", createdByUsername: "alice" });
    expect(
      toRunView({ ...run, trigger: { id: "wtr_2", created_by: null, created_by_username: null } })
        .trigger,
    ).toEqual({ id: "wtr_2", createdByUsername: null });
  });
});

describe("approver role", () => {
  it("is accepted by the role and user guards login and /api/me pass through", () => {
    expect(isAtlasRole("approver")).toBe(true);
    expect(isAtlasUser({ id: "usr_1", username: "rev", role: "approver" })).toBe(true);
    expect(roleLabel("approver")).toBe("Approver");
    expect(isAtlasRole("reviewer")).toBe(false);
  });

  it("is offered the inbox but not the permission-gated pages it cannot read", () => {
    expect(canSeeDestination("/approvals", "approver")).toBe(true);
    expect(canSeeDestination("/runs", "approver")).toBe(true);
    for (const page of ["/deliveries", "/usage", "/audit", "/users"]) {
      expect(canSeeDestination(page, "approver")).toBe(false);
    }
  });

  it("offers the inbox only to roles that can decide", () => {
    expect(canSeeDestination("/approvals", "admin")).toBe(true);
    expect(canSeeDestination("/approvals", "operator")).toBe(true);
    expect(canSeeDestination("/approvals", "viewer")).toBe(false);
    expect(canSeeDestination("/approvals", "auditor")).toBe(false);
    expect(canSeeDestination("/approvals", undefined)).toBe(false);
  });
});

describe("parseOverrideReason", () => {
  it("requires a non-blank string and returns it trimmed", () => {
    expect(parseOverrideReason(undefined).ok).toBe(false);
    expect(parseOverrideReason(42).ok).toBe(false);
    expect(parseOverrideReason("   \n ").ok).toBe(false);
    expect(parseOverrideReason("  Approver on leave  ")).toEqual({
      ok: true,
      reason: "Approver on leave",
    });
  });

  it("counts code points, not UTF-16 units, against the 500 limit", () => {
    // Each emoji is one code point and two UTF-16 units.
    expect(parseOverrideReason("😀".repeat(OVERRIDE_REASON_MAX)).ok).toBe(true);
    expect(parseOverrideReason("😀".repeat(OVERRIDE_REASON_MAX + 1)).ok).toBe(false);
  });
});

describe("describeAge", () => {
  const now = new Date("2026-12-01T12:00:00Z");
  it("rounds down to minutes, hours, then days", () => {
    expect(describeAge("2026-12-01T11:59:40Z", now)).toBe("now");
    expect(describeAge("2026-12-01T11:48:00Z", now)).toBe("12 min");
    expect(describeAge("2026-12-01T09:00:00Z", now)).toBe("3 h");
    expect(describeAge("2026-11-28T12:00:00Z", now)).toBe("3 d");
    expect(describeAge("not a date", now)).toBe("—");
  });
});

describe("decision input validators", () => {
  it("treats only an explicit boolean true as an override, and then requires a reason", () => {
    expect(parseOverrideInput(undefined, "x")).toBeUndefined();
    expect(parseOverrideInput(false, undefined)).toBeUndefined();
    expect(() => parseOverrideInput("true", "x")).toThrow(/boolean/);
    expect(() => parseOverrideInput(1, "x")).toThrow(/boolean/);
    expect(() => parseOverrideInput(true, undefined)).toThrow(/reason is required/);
    expect(() => parseOverrideInput(true, "   ")).toThrow(/reason is required/);
    expect(parseOverrideInput(true, " Approver on leave ")).toEqual({
      reason: "Approver on leave",
    });
  });

  it("accepts only eligible=me", () => {
    expect(parseEligibleFilter(undefined)).toBeUndefined();
    expect(parseEligibleFilter("me")).toBe("me");
    expect(() => parseEligibleFilter("all")).toThrow();
    expect(() => parseEligibleFilter("")).toThrow();
  });
});

describe("scanUnstaffedApprovals", () => {
  function event(seq: number, type: string, approvalId?: string): AtlasWorkflowEvent {
    return {
      id: seq,
      run_id: "wfr_1",
      seq,
      event_type: type,
      node_key: "review",
      payload: approvalId ? { approval_id: approvalId } : {},
      created_at: "2026-12-01T09:00:00Z",
    };
  }
  function pages(all: AtlasWorkflowEvent[], size: number) {
    const seen: number[] = [];
    const fetchPage = async (after: number): Promise<AtlasWorkflowEventPage> => {
      seen.push(after);
      const events = all.filter((e) => e.seq > after).slice(0, size);
      const last = events.at(-1)?.seq ?? after;
      return { events, after, next_after: last, has_more: all.some((e) => e.seq > last) };
    };
    return { fetchPage, seen };
  }

  it("follows the cursor across pages and collects only approval_unstaffed IDs", async () => {
    const history = [
      event(1, "run_started"),
      event(2, "approval_created", "apr_a"),
      event(3, "approval_unstaffed", "apr_a"),
      event(4, "approval_created", "apr_b"),
      event(5, "approval_unstaffed", "apr_b"),
    ];
    const { fetchPage, seen } = pages(history, 2);
    expect(await scanUnstaffedApprovals(fetchPage, 5)).toEqual({
      approvalIds: ["apr_a", "apr_b"],
      complete: true,
    });
    expect(seen).toEqual([0, 2, 4]);
  });

  it("reports an incomplete scan when the history is longer than the page budget", async () => {
    const history = Array.from({ length: 10 }, (_, i) => event(i + 1, "run_event"));
    history.push(event(11, "approval_unstaffed", "apr_late"));
    const { fetchPage } = pages(history, 2);
    expect(await scanUnstaffedApprovals(fetchPage, 3)).toEqual({
      approvalIds: [],
      complete: false,
    });
  });

  it("stops instead of looping when the cursor does not advance", async () => {
    let calls = 0;
    const stuck = async (after: number): Promise<AtlasWorkflowEventPage> => {
      calls += 1;
      return { events: [], after, next_after: after, has_more: true };
    };
    expect(await scanUnstaffedApprovals(stuck, 5)).toEqual({ approvalIds: [], complete: false });
    expect(calls).toBe(1);
  });
});
