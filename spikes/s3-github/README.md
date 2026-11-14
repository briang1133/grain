# Spike S3: GitHub from the app (issue #3)

Throwaway code that answers spike S3.

- `app/server.mjs`: a minimal Node Databricks App. It signs a JWT with the GitHub App's private key (RS256, issuer = client ID), exchanges it for an installation token scoped to one repository and the permissions the spike needs, then creates a branch, commits a file, opens a draft pull request, reads check runs and the combined commit status, and finally closes the pull request and deletes the branch.
- `app/app.yaml`: IDs are placeholders. The private key reaches the app as an environment variable from the app's `secret` resource (`github-key`), which points at `grain/github-app-private-key` in a Databricks secret scope. No key is ever in the repo.

Results: `docs/findings/m0-s3-github-from-app.md`.
