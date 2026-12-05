# Frontend integration checklist (PS-BLK-01 evidence fields)

The backend now returns more evidence in `GET /api/commitments/:id/journey`.
The frontend is owned by a separate contributor; **nothing in `frontend/` was
changed**. This list says what is new and what the UI should do with it.

## New fields

On every **event** node (`root`, and each reaction event):

| Field | Type | Meaning |
| --- | --- | --- |
| `verificationAuthority` | `GITHUB_API` \| `LOCAL_GITHUB_STANDIN` \| `GITHUB_UNKNOWN_HOST` \| `ONCHAIN_SETTLEMENT` \| `NONE` | Who confirmed the facts. Only `GITHUB_API` means api.github.com answered |
| `verifiedVia` | `string \| null` | The host that answered (`api.github.com`, a stand-in host, or `chain:<id>`) |
| `provenanceLabel` | `string` | A plain sentence to show next to the badge, e.g. "Signed webhook, verified against a local GitHub stand-in (…), not GitHub" |
| `notifications` | `{ type, entityType, entityId, recipients, firstSentAt }[]` | Who was told: `EVENT_AFFECTS_PROJECT` (maintainers of directly affected projects) and `COMMITMENT_TRIGGERED` (downstream and sponsor maintainers). Counts only, no identities |
| `impact` | (unchanged) | Affected / unaffected projects with version ranges |

On every **commitment** node reached from an event:

| Field | Type | Meaning |
| --- | --- | --- |
| `conditionResults` | `null` or `{ eligible, when[], if[], severity, versionCompatibility, fundingEligible }` | The stored WHEN/IF evaluation of this commitment against that event. Each check is `{ condition, passed, detail }`. `when` = upstream + event type; `if` = status, severity, major-version bump, version impact, full funding, parent milestone |

`provenance` keeps its existing values so `ProvenanceBadge` does not break.

## Required UI changes (for the frontend owner)

1. **Honest GitHub label (important).** `ProvenanceBadge` shows "GitHub-verified"
   for any `provenance: GITHUB_VERIFIED`. When `verificationAuthority` is
   `LOCAL_GITHUB_STANDIN` (every local/e2e run) it must not say GitHub-verified:
   show `provenanceLabel`, or a "Verified by local GitHub stand-in" badge.
   Affects `features/journey/ProvenanceBadge.tsx`, `features/demo/DemoPage.tsx`
   (event step, and the static `GITHUB_VERIFIED` badge near line 885).
2. **/demo "Upstream event" step:** list Project B's `conditionResults` (WHEN and IF
   checks with ✓/✗ and `detail`), and the `notifications` counts ("Project B
   maintainers notified").
3. **Simulated trigger:** when the root event is `SIMULATED` and the commitment
   has a confirmed `TRIGGER` transaction, label it "Simulated event — triggered
   on a test chain (ALLOW_SIMULATED_ONCHAIN_TRIGGER)".
4. Add the new fields to `lib/api/journey.ts` types (all optional-safe).
5. Re-run `node scripts/api-contract-check.mjs`, the frontend unit tests and
   `frontend/e2e/scenario.mjs` after the change.

## Screens still missing

- No sponsor-wallet "trigger on-chain" action (the oracle path above covers demos).
- No pause-funding or succession screens: those actions are not implemented in
  the backend or contracts.
