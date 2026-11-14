# Spike S1: agent run as a job (issue #1)

Throwaway code that answers spike S1. It is not the real `app/` or `worker/` and should not be built on.

- `app/`: a minimal Node Databricks App with a Lakebase resource and a model serving resource. At startup it creates its own job, so the job is owned by and runs as the app's service principal. `POST /api/experiment` starts one cold run and then warm runs back to back, writing a `requested` row before each `run-now`.
- `worker/run.py`: the job's entry point. Serverless jobs run Python, so this wrapper gets a workspace token and a Lakebase credential through the Databricks SDK, downloads a Node build for the job's CPU (see below), and runs the bundled worker.
- `worker/src/worker.ts`: the agent loop: clone a public repo, ask `databricks-gpt-oss-120b` for a one-line README summary, write `SUMMARY.md`, write a progress row to Lakebase after each step. `npm run build` bundles it, with `pg`, into one file.

Results are in `docs/decisions.md` (decision 17) and `docs/findings/m0-s1-agent-job.md`.
