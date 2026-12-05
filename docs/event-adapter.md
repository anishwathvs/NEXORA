# Event adapter and version-aware impact

PS-BLK-01 step 4: *"An event adapter notifies Project B."* NEXORA receives
upstream events in four ways, and labels each one everywhere it appears:

| Way in | `source` | Label in the app | Can settle on-chain automatically |
| --- | --- | --- | --- |
| Signed GitHub webhook (`release`, `repository_advisory`) | `GITHUB` | "GitHub", "Received from a signed GitHub webhook", then "Source verified" once the GitHub API confirms it | Yes, once VERIFIED |
| Maintainer form with a GitHub URL and "Verify against GitHub" | `GITHUB` | "GitHub" + verification badge | Yes, once VERIFIED |
| Maintainer form without verification | `MANUAL` | "Manually registered" | No (the sponsor can trigger from their wallet) |
| Maintainer form, "Simulated demonstration event" | `SIMULATED` | "Simulated (demo)" | No |
| Chain Reaction Engine after a confirmed parent payment | `CHAIN_REACTION` | "Chain reaction" | Yes, once the parent payment is final |

## GitHub webhooks

Set `GITHUB_WEBHOOK_SECRET` on the server. A maintainer opens their project
page, card **GitHub event adapter**, and copies the payload URL
(`https://<app>/api/webhooks/github`), content type `application/json`,
the events (Releases, Repository advisories) and the secret into the
repository's *Settings → Webhooks*.

What the receiver checks, in order (nothing is stored until step 4 passes):

1. Server configured (else 503), JSON content type (else 415), headers
   `X-GitHub-Event` and `X-GitHub-Delivery` present and well formed (else 400).
2. The body parses and names a repository (else 400).
3. The repository is registered in NEXORA **and** `X-Hub-Signature-256` is
   the HMAC-SHA256 of the exact raw body with that project's current secret,
   compared in constant time (else 401). Both failures give the same answer,
   so unsigned requests cannot find out which repositories are registered.
   Each project's secret is derived from the master secret,
   `HMAC(GITHUB_WEBHOOK_SECRET, projectId)` (and, once rotated,
   `HMAC(GITHUB_WEBHOOK_SECRET, projectId:vN)`): a maintainer of one project
   cannot sign deliveries for another.
4. The payload is valid for its event type (else 400). Other event types,
   drafts and non-`published` actions are recorded as IGNORED.
5. **Duplicates and retries**: deliveries are keyed by `X-GitHub-Delivery`.
   A redelivery of a processed or ignored delivery answers `duplicate`; one
   that FAILED is processed again (attempts are counted). The same delivery
   id with a different body is refused (409). The same release arriving under
   a new delivery id, or already registered manually, maps to the existing
   event, which is processed at most once.
6. The event is created (`registeredById` null), processed through the
   existing commitment engine, then checked with the GitHub API (release
   exists and is published; advisory published, severity not overstated).
   A signature alone never makes an event VERIFIED.

### Rotating a project's secret

If a project's secret may have leaked, a maintainer clicks **Rotate secret**
on the project page (`POST /projects/:id/webhook/rotate-secret`). NEXORA
issues the next version of that project's secret; deliveries signed with the
previous one are rejected from then on, and no other project is affected.
The maintainer pastes the new secret into the repository's webhook settings.
The audit log records `project.webhook_secret_rotated` with the new version
number, never a secret. Version 1 is the original derivation, so webhooks
installed before rotation existed keep working without any change.

Rotating `GITHUB_WEBHOOK_SECRET` itself changes every project's secret at
once: every repository's webhook must then be updated.

Every delivery outcome is in `WebhookDelivery` and the audit log
(`webhook.processed`, `webhook.ignored`, `webhook.failed`), and the last 20
appear on the project page.

### Release classification

The webhook does not say what the previous release was. NEXORA takes the
highest earlier stable version from its own events and the repository's
GitHub release list, then:

- `BREAKING_CHANGE` when the major version rises, or the notes announce a
  "BREAKING CHANGE"; otherwise `RELEASE`.
- Severity `LOW` for a prerelease; `CRITICAL` when the name or notes say
  "critical"; `HIGH` for a breaking change; `MEDIUM` otherwise.

The reasons are written into the event's description.

## Version-aware impact

`backend/src/modules/dependencies/version-impact.ts`, with the range each
downstream project declared for the dependency (npm semver semantics):

- **Major release**: affected when the range still admits the old major line
  (a migration is needed); unaffected when it only admits the new major. A
  release on a higher major line than the range admits counts as major even
  without a known previous version.
- **Minor / patch**: affected when the range admits the new version;
  otherwise pinned, unaffected. Prereleases are not selected by ordinary
  ranges.
- **Security advisory**: affected when the range overlaps the vulnerable
  versions.
- **No range, or not semver** (e.g. a git URL): `UNKNOWN`, treated as
  affected and labelled "Assumed affected".
- **Deprecation / abandonment**: affects every dependent.
- **Transitive dependents** are affected only through an affected project.

Only maintainers of affected direct dependents are notified, and a
commitment whose downstream project is unaffected fails its `versionImpact`
check and is not triggered.

## Limits

- Webhooks are configured per repository by its maintainers; there is no
  GitHub App installation flow.
- Global `security_advisory` events are not consumed, only repository
  advisories.
- A maintainer who sees their project's secret could sign a fake delivery for
  their own repository; such an event still fails GitHub API verification
  and so cannot settle on-chain.
- Project secrets are derived, not stored: whoever holds the master secret
  can compute all of them. It lives only in Secret Manager.
- GitHub signs the body but not the `X-GitHub-Delivery` header, so a captured
  delivery can be resent under a new delivery id. It is then matched to the
  event it already created and changes nothing (the same release is processed
  at most once); there is no timestamp to reject old deliveries outright.
- Webhook requests count towards the API-wide per-IP rate limit
  (`API_RATE_LIMIT_PER_MINUTE`, default 600). GitHub retries nothing
  automatically, so a delivery refused with 429 has to be redelivered from the
  repository's webhook page.
