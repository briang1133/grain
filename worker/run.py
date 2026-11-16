"""Grain agent run: the job's entry point (issue #24, decisions 19 and 23).

Serverless job tasks run Python, so this wrapper gets what the TypeScript worker needs and runs it:
- a workspace token and a Lakebase credential for the job's identity, the app's service principal;
- the GitHub App's private key from the secret scope, through dbutils (the only supported way);
- Node for this machine's CPU, downloaded and checked against its published SHA-256.

Credentials reach the worker as environment variables, never as job parameters, so they never
appear in the job's run history.

Parameters (positional): run_id, lakebase_endpoint, pg_host, pg_database, analytics_repo,
github_client_id, github_installation_id, secret_scope, github_key_secret, and optionally
model_endpoint (the serving endpoint agents call; decision 36).
"""
import hashlib
import inspect
import os
import platform
import subprocess
import sys
import tarfile
import time
import urllib.request

NODE_VERSION = "v22.11.0"
# The hash-checked tarball kept in a volume, used when nodejs.org cannot be reached (decision 23).
NODE_FALLBACK = f"/Volumes/workspace/grain/runtime/node/node-{NODE_VERSION}-linux-{{arch}}.tar.xz"


def ensure_node():
    arch = {"aarch64": "arm64", "x86_64": "x64"}[platform.machine()]
    name = f"node-{NODE_VERSION}-linux-{arch}"
    node = f"/tmp/{name}/bin/node"
    if os.path.exists(node):
        return node
    base = f"https://nodejs.org/dist/{NODE_VERSION}"
    tarball = f"/tmp/{name}.tar.xz"
    try:
        sums = urllib.request.urlopen(f"{base}/SHASUMS256.txt", timeout=30).read().decode()
        want = next(line.split()[0] for line in sums.splitlines() if line.endswith(f"{name}.tar.xz"))
        data = urllib.request.urlopen(f"{base}/{name}.tar.xz", timeout=120).read()
    except Exception as err:  # noqa: BLE001 - any network failure falls back to the volume
        print(f"nodejs.org unreachable ({err}); using the volume copy", flush=True)
        fallback = NODE_FALLBACK.format(arch=arch)
        with open(f"{fallback}.sha256") as f:
            want = f.read().split()[0]
        with open(fallback, "rb") as f:
            data = f.read()
    if hashlib.sha256(data).hexdigest() != want:
        raise RuntimeError("The Node download failed its checksum; not running it.")
    with open(tarball, "wb") as f:
        f.write(data)
    with tarfile.open(tarball) as tf:
        tf.extractall("/tmp", filter="data")
    return node


def main():
    t0 = time.time()
    (run_id, endpoint, pg_host, pg_database, repo, client_id, installation_id, scope, key_name) = sys.argv[1:10]
    model_endpoint = sys.argv[10] if len(sys.argv) > 10 else ""

    from databricks.sdk import WorkspaceClient
    from databricks.sdk.runtime import dbutils

    w = WorkspaceClient()
    me = w.current_user.me()
    auth_header = w.config.authenticate()["Authorization"]
    # The preinstalled SDK has no postgres service; call the endpoint through the generic client.
    pg_token = w.api_client.do("POST", "/api/2.0/postgres/credentials", body={"endpoint": endpoint})["token"]
    private_key = dbutils.secrets.get(scope=scope, key=key_name)
    node = ensure_node()
    print(f"run {run_id}: ready as {me.user_name} in {round(time.time() - t0, 1)} s", flush=True)

    env = dict(os.environ)
    env.update({
        "DATABRICKS_HOST": w.config.host,
        "DATABRICKS_AUTH_HEADER": auth_header,
        "PGHOST": pg_host,
        "PGDATABASE": pg_database,
        "PGUSER": me.user_name,
        "PGPASSWORD": pg_token,
        "GRAIN_ANALYTICS_REPO": repo,
        "GRAIN_GITHUB_APP_CLIENT_ID": client_id,
        "GRAIN_GITHUB_APP_INSTALLATION_ID": installation_id,
        "GITHUB_APP_PRIVATE_KEY": private_key,
        "GRAIN_MODEL_ENDPOINT": model_endpoint,
    })
    # Jobs exec this file without setting __file__; the code object keeps the path.
    here = os.path.dirname(inspect.currentframe().f_code.co_filename)
    rc = subprocess.run([node, os.path.join(here, "worker.js"), f"--run-id={run_id}"], env=env).returncode
    if rc != 0:
        raise RuntimeError(f"The worker finished with exit code {rc}; the run's error is on the issue.")


main()
