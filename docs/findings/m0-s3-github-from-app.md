# M0 spike S3: GitHub from the app (issue #3)

Measured 14 November 2026. Code: `spikes/s3-github/`.

## Setup

- GitHub App `grain-adlc`, owned by the repo owner's account and installed on one repository, `briang1133/dental-synthetic-data-generator`. Webhooks off.
- Repository permissions: Contents read and write, Pull requests read and write, Checks read, Commit statuses read, Metadata read. Nothing else, and in particular no Administration, so the app cannot change branch protection.
- The private key is in the Databricks secret scope `grain`, key `github-app-private-key`. The owner put it there from their own machine with `databricks secrets put-secret`; it never passed through this repo or the agent session.
- A Databricks App (`grain-s3`, Node, no npm dependencies) has a `secret` resource pointing at that key. The key reaches the app only as an environment variable (`valueFrom` the resource).

## What the app did

On a click from a signed-in user, the app:

1. Signed a JWT with RS256 using `node:crypto`. The issuer is the GitHub App's client ID, as GitHub's docs now recommend over the app ID. The `iat` is set 60 s in the past and `exp` 9 minutes ahead.
2. Exchanged the JWT for an installation token restricted to the one repository and to the permissions the spike uses.
3. Read the repository and its default branch.
4. Created a branch, committed a file to it, and opened a draft pull request.
5. Read check runs and the combined commit status for the new commit.
6. Closed the pull request and deleted the branch.

All calls send `X-GitHub-Api-Version: 2026-03-10`.

## Results

| Step | Time |
|---|---|
| Installation token (JWT and exchange) | 241 ms |
| Read repository and default branch | 466 ms |
| Create branch | 558 ms |
| Commit file (contents API) | 907 ms |
| Open draft pull request | 1.2 s |
| Read CI status (after a deliberate 15 s wait) | 15.5 s |
| Close pull request and delete branch | 1.3 s |
| Whole run | 20.2 s |

Every step succeeded. The test pull request was `briang1133/dental-synthetic-data-generator#11`, now closed with its branch deleted. The app reached `api.github.com` from Databricks Apps on Free Edition with no network configuration.

## Gaps and findings

- **CI status was readable but there was no CI to read.** The commit had no check runs, and the combined status was `pending` with zero statuses. GitHub reports `pending` when nothing has posted a status at all, so Grain must treat "pending with no statuses and no check runs" as "no CI configured", not as "waiting". Reading a real CI result is still unproven (open question 21).
- **Secret permissions are per scope.** Attaching one secret as an app resource gave the app's service principal READ on the whole `grain` scope. Keep only secrets the app may read in that scope; anything the app must not see goes in another scope.
- **Commits are attributed to the app** (`grain-adlc[bot]`), not to the person who clicked. Attributing commits to the user would need GitHub user-to-server tokens. Not needed for the MVP.
- The reference analytics repo's `main` is still at `a2bdcd0`, the commit `docs/reference-analytics-repo.md` was written against.

## Manual steps for adopters

These feed `docs/deploy.md` (issue #12).

1. Create a GitHub App on the team's account or organisation, with the permissions above, webhooks off, and no user authorization settings.
2. Install it on the analytics repository only.
3. Generate a private key, store it with `databricks secrets put-secret <scope> github-app-private-key`, and delete the downloaded file.
4. Put the client ID and installation ID in config. Neither is secret.
5. Keep branch protection on the analytics repo's `main` requiring a human approval, so the app cannot merge on its own.
