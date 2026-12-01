import type { AtlasWorkflowEventPage } from "./atlas-types";

/** Pages read per scan; with 1,000 events a page that is 5,000 events. */
export const UNSTAFFED_SCAN_PAGES = 5;
export const UNSTAFFED_SCAN_PAGE_SIZE = 1_000;

/**
 * Collects the approval IDs of `approval_unstaffed` run events (Atlas G1) by following the
 * run-events cursor from the start.
 *
 * ponytail: bounded linear scan of at most `pages` pages; `complete: false` says the history was
 * longer. An event-type filter on Atlas is the upgrade path (`docs/ATLAS_LIMITATIONS.md`).
 */
export async function scanUnstaffedApprovals(
  fetchPage: (after: number) => Promise<AtlasWorkflowEventPage>,
  pages = UNSTAFFED_SCAN_PAGES,
): Promise<{ approvalIds: string[]; complete: boolean }> {
  const approvalIds = new Set<string>();
  let after = 0;
  for (let page = 0; page < pages; page += 1) {
    const result = await fetchPage(after);
    for (const event of result.events) {
      const approvalId = event.payload?.approval_id;
      if (event.event_type === "approval_unstaffed" && typeof approvalId === "string") {
        approvalIds.add(approvalId);
      }
    }
    // A cursor that does not advance would re-read the same page forever; stop as incomplete.
    if (!result.has_more) return { approvalIds: [...approvalIds], complete: true };
    if (result.next_after <= after) break;
    after = result.next_after;
  }
  return { approvalIds: [...approvalIds], complete: false };
}
