# GitHub repository verification

NEXORA records three separate facts about a project's repository. Each is
recorded only on evidence, and the UI labels them separately.

| Fact | Evidence | Recorded as |
| --- | --- | --- |
| **Exists** | `GET /repos/{owner}/{repo}` on GitHub's API answers 200 | `repositoryStatus = FOUND`, plus `githubRepoId`, `defaultBranch`, `repositoryArchived` |
| **Accessible** | the same answer's `private` flag: public, or private and readable with the server's `GITHUB_TOKEN` | `repositoryPrivate` |
| **Controlled** by the project's maintainers | a committed `.nexora-verify` file (write access), or a webhook delivery signed with the project's secret (admin access) | `ownershipStatus = VERIFIED`, `ownershipMethod = REPOSITORY_FILE \| SIGNED_WEBHOOK` |

"Control verified" means someone with write or admin access to the
repository acted for this NEXORA project. It is not legal ownership.

## When it runs

- **At registration.** The lookup runs outside the database transaction.
  - 200 → FOUND.
  - 404 → NOT_FOUND. GitHub returns 404 both for a missing repository and for
    a private one the server cannot read; the stored detail says so.
  - Network errors, timeouts, rate limits (429, or 403 with
    `x-ratelimit-remaining: 0`, reported with the reset time) and a rejected
    token (401) → UNAVAILABLE. They are never reported as NOT_FOUND.
  - If GitHub answers under another name (the repository was renamed or
    transferred), registration is refused with 409 and the current name.
  - NOT_FOUND and UNAVAILABLE projects are still registered unless
    `GITHUB_REQUIRE_REPOSITORY=true`.
- **On demand.** `POST /projects/:id/repository/check` (maintainers) runs the
  lookup again. If the same name now has a different GitHub id (the
  repository was deleted and recreated), the check is refused with 409 and the
  stored identity is kept.

## Proving control

1. **Repository file.** Commit `.nexora-verify` to the root of the default
   branch with the line `nexora-project=<projectId>`, which the project page
   shows. Then call `POST /projects/:id/ownership/verify`. The server reads the
   file through GitHub's contents API. The project id cannot be planted in
   someone else's repository without write access.
2. **Signed webhook.** Install the webhook shown on the project page. The
   first delivery signed with the project's derived secret (a `ping` is
   enough) marks control VERIFIED with method SIGNED_WEBHOOK. Installing a
   webhook needs admin access, and the secret is only shown to the project's
   maintainers.
   - The delivery also pins `githubRepoId` if it was unknown.
   - Later deliveries from another repository id under the same name are
     refused with 409.
   - Unsigned or mis-signed deliveries are rejected with 401 and prove nothing.

Every verification is written to the audit log
(`project.repository_checked`, `project.ownership_verified`).

## What works without GitHub OAuth or a GitHub App

Everything above. NEXORA users sign in with a wallet, so the server has no
per-user GitHub credentials and cannot ask GitHub "is this user an admin of
this repository?". The file and webhook proofs answer that question with
actions only a repository writer or admin can take.

`GITHUB_TOKEN` is optional. Without it, only public repositories can be
checked, under GitHub's unauthenticated limit of 60 requests per hour per IP.
A per-user check with GitHub OAuth would be an addition, not a replacement.

## Limits

- A file or webhook proof shows control at the time it was given. It is not
  re-checked on a schedule, and removing the file later does not revoke it.
- The contents API reads files up to 1 MB. The proof file is one line.
- Ownership is per repository, not per GitHub organisation.
