# M0 spike S1: agent run as a job (issue #1)

Measured 14 November 2026 on the Free Edition development workspace (AWS us-east-2, serverless jobs, environment version 4). Code: `spikes/s1-agent-job/`.

## What ran

1. A person clicks a button in a Databricks App (Node, signed in through the workspace).
2. The app writes a `requested` row to Lakebase, then calls `jobs/run-now` as its own service principal.
3. The job, also running as the app's service principal, runs a Python wrapper. The wrapper gets a workspace token and a Lakebase credential, downloads Node for the job's CPU, and runs a bundled TypeScript worker.
4. The worker connects to Lakebase, writes `worker_started`, clones a public GitHub repo, asks `databricks-gpt-oss-120b` for a one-line README summary, writes `SUMMARY.md`, and writes a progress row after each step.

Latency is measured on the database clock: the first `worker_started` row minus the `requested` row.

## Results

| Run | Request to first progress row | Request to done | Wrapper (auth and Node download) | Node download | Clone | Model call |
|---|---|---|---|---|---|---|
| cold | 18.2 s | 19.7 s | 8.8 s | 7.2 s | 0.9 s | 0.6 s |
| warm 1 | 16.0 s | 17.9 s | 7.5 s | 5.9 s | 0.9 s | 0.9 s |
| warm 2 | 16.3 s | 18.1 s | 8.0 s | 6.3 s | 1.1 s | 0.7 s |
| warm 3 | 18.6 s | 20.3 s | 9.2 s | 7.6 s | 1.1 s | 0.6 s |

"Warm" means started as soon as the previous run finished. Other figures from the same runs:

- Platform time from `run-now` to the wrapper starting: 8.3 to 9.4 s per run. Jobs reported 2 s setup and no queueing.
- Warm runs are not faster. Each serverless job run starts on fresh compute, and `/tmp` from the previous run is gone.
- Lakebase connect from the job: about 130 ms. The compute had not scaled to zero (the default suspend timeout is 24 hours), so a cold database start was not measured.
- Deploying a new snapshot of the app: 11 s from deploy to running.

## Did the runtime install cleanly?

| Tool | Result |
|---|---|
| Git | Yes. Git 2.56.0 is preinstalled; a shallow public clone took 0.9 to 1.2 s |
| Model client | Yes, nothing to install. The worker calls the serving endpoint over HTTPS with the job's token, using Node's built-in `fetch` |
| Lakebase client | Yes. `pg` is bundled into the worker with esbuild (183 KB single file), so no `npm install` runs in the job |
| Node | **No, not as shipped.** Job compute is aarch64, but `/usr/local/bin/node` on the image is an x86-64 binary and fails with `Exec format error`. There is no `npm`. Downloading the official Node 22 ARM64 build from nodejs.org, checking its SHA-256 against the published list, and extracting it works, but costs 6 to 7.6 s on every run |
| Databricks CLI | **No.** It is on the path but refuses to run: "only supported for interactive use from the web terminal on x86 compute". Use the REST API or the SDK |
| Databricks Python SDK | Preinstalled version 0.49.0 has no `postgres` service. The REST endpoint `POST /api/2.0/postgres/credentials` works through the SDK's generic client |

## Other findings

- A job cannot be bound to run as the app's service principal from outside: that needs the `servicePrincipal.user` role, which is granted through account-level access-control APIs that Free Edition does not expose. Instead, the app creates its own job at startup. The job is then owned by, and runs as, the app's service principal with no extra grants. S2 must decide how a bundle-deployed job gets the same identity (open question 18).
- Python files run by a job have no `__file__`; the code object's filename gives the path.
- Lakebase on Free Edition: one project, a 1 CU compute, and a 512 MB storage limit per branch.

## What this means for the architecture

- Decision 8 stands. 16 to 19 s before the first progress row is too slow for a conversational turn where a person is waiting. Short turns stay in the app; stage runs are jobs.
- The trigger in `docs/architecture.md` ("if job start-up is only a few seconds, run every agent turn as a job") is not met. Even without the Node download, platform start-up alone is 8 to 9 s.
- The fallback worker app is not needed: Git, the model client and the Lakebase client all work inside a job.
- A TypeScript worker costs 6 to 7.6 s per run to fetch Node. This is a choice for issue #4 (open question 17).
