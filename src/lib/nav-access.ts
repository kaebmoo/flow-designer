import type { AtlasRole } from "./atlas-types";

/**
 * Destinations that not every role can read, and who can.
 *
 * Transcribed from the role/permission matrix in `docs/BACKEND_INTEGRATION.md` (re-verified at
 * Atlas `5cdb931`, which adds `approver`): `/audit` and `/usage` need `audit.read`, `/deliveries` needs
 * `deliveries.read`, and `/users` needs `admin`. `/approvals` is a plain `read`, but it lists only
 * gates the caller may decide, so it is offered to the roles holding `approvals.decide` (admin,
 * operator and, since Atlas G1, approver). Every other destination is a plain `read`, which all
 * five roles hold, so it is absent here.
 *
 * This is **UX only** — the "hide/disable" carve-out, not a second authorization system. Three
 * things make hiding safe rather than a security claim: Atlas re-checks the real role on every
 * call, `_app`'s loader re-verifies the identity on every navigation so this role is current
 * rather than a cookie cache, and each of these pages still renders its own explicit forbidden
 * state when reached directly by URL. The worst case of a role changing underneath us is a link
 * missing for one navigation — never a page that becomes reachable.
 *
 * Why hide instead of disable: an external tenant is a first-class audience here, and a rail of
 * fourteen icons that mostly answer 403 advertises an internal control plane they cannot enter.
 */
const RESTRICTED_DESTINATIONS: Record<string, readonly AtlasRole[]> = {
  "/approvals": ["admin", "operator", "approver"],
  "/deliveries": ["admin", "operator", "auditor"],
  "/usage": ["admin", "auditor"],
  "/audit": ["admin", "auditor"],
  "/users": ["admin"],
};

/** Whether the navigation offers `to` to this role. UX only — see above. */
export function canSeeDestination(to: string, role: AtlasRole | undefined): boolean {
  const allowed = RESTRICTED_DESTINATIONS[to];
  return allowed === undefined || (role !== undefined && allowed.includes(role));
}
