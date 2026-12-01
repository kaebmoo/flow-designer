/**
 * The admin-override reason rule from Atlas G1 (ADR 0003): a string of 1–500 Unicode code points
 * after trimming. Shared by the override dialog and `decideApprovalFn`'s validator so the browser
 * says what is wrong before a round trip; Atlas re-checks and stays the authority (its stricter
 * cases, such as unpaired surrogates, still come back as `invalid_override_reason`).
 */
export const OVERRIDE_REASON_MAX = 500;

export type OverrideReasonParse = { ok: true; reason: string } | { ok: false; message: string };

export function parseOverrideReason(raw: unknown): OverrideReasonParse {
  if (typeof raw !== "string") return { ok: false, message: "A reason is required." };
  const reason = raw.trim();
  const length = [...reason].length;
  if (length === 0) return { ok: false, message: "A reason is required." };
  if (length > OVERRIDE_REASON_MAX) {
    return {
      ok: false,
      message: `Keep the reason to ${OVERRIDE_REASON_MAX} characters; this one has ${length}.`,
    };
  }
  return { ok: true, reason };
}

/**
 * The override half of `decideApprovalFn`'s input: an override is opt-in by an explicit boolean
 * `true` only (ADR 0003), and then needs a valid reason. Throws the validator's message.
 */
export function parseOverrideInput(flag: unknown, reason: unknown): { reason: string } | undefined {
  if (flag === undefined || flag === null || flag === false) return undefined;
  if (flag !== true) throw new Error("override must be a boolean.");
  const parsed = parseOverrideReason(reason);
  if (!parsed.ok) throw new Error(parsed.message);
  return { reason: parsed.reason };
}

/** `listApprovalsFn`'s `eligible` filter: `"me"` is the only value Atlas G1 defines. */
export function parseEligibleFilter(value: unknown): "me" | undefined {
  if (value === undefined || value === null) return undefined;
  if (value !== "me") throw new Error('eligible must be "me".');
  return "me";
}
