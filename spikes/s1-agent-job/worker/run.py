"""S1 spike job entry point.

Serverless job tasks run Python. This wrapper uses the Databricks SDK's
runtime auth to get a workspace token and a Lakebase credential, records
which tools are present, then runs the bundled Node worker.
Throwaway code for spike S1.
"""
import json
import os
import shutil
import subprocess
import sys
import time

t0 = time.time()
run_key = sys.argv[1]
endpoint = sys.argv[2]  # projects/<p>/branches/<b>/endpoints/<e>
pg_host = sys.argv[3]
pg_database = sys.argv[4]

from databricks.sdk import WorkspaceClient  # noqa: E402

w = WorkspaceClient()
me = w.current_user.me()
auth_header = w.config.authenticate()["Authorization"]
# The SDK preinstalled in serverless environment version 4 has no `postgres`
# service, so call the REST endpoint through the generic client.
pg_token = w.api_client.do("POST", "/api/2.0/postgres/credentials", body={"endpoint": endpoint})["token"]
import databricks.sdk.version as sdk_version  # noqa: E402
tools = {t: shutil.which(t) for t in ["git", "node", "npm", "databricks"]}


def ensure_node(version="v22.11.0"):
    """Serverless job compute is aarch64 but the preinstalled node is x86-64,
    so fetch the official build for this CPU and check its published hash."""
    import hashlib
    import platform
    import tarfile
    import urllib.request

    arch = {"aarch64": "arm64", "x86_64": "x64"}[platform.machine()]
    name = f"node-{version}-linux-{arch}"
    node = f"/tmp/{name}/bin/node"
    if os.path.exists(node):
        return node, 0
    t = time.time()
    base = f"https://nodejs.org/dist/{version}"
    sums = urllib.request.urlopen(f"{base}/SHASUMS256.txt", timeout=30).read().decode()
    want = next(line.split()[0] for line in sums.splitlines() if line.endswith(f"{name}.tar.xz"))
    data = urllib.request.urlopen(f"{base}/{name}.tar.xz", timeout=60).read()
    if hashlib.sha256(data).hexdigest() != want:
        raise RuntimeError("node download failed its checksum")
    path = f"/tmp/{name}.tar.xz"
    with open(path, "wb") as f:
        f.write(data)
    with tarfile.open(path) as tf:
        tf.extractall("/tmp", filter="data")
    return node, round((time.time() - t) * 1000)


node_bin, node_ms = ensure_node()
cli_version = None
if tools["databricks"]:
    cli_version = subprocess.run(["databricks", "--version"], capture_output=True, text=True).stdout.strip()
print("WRAPPER " + json.dumps({
    "identity": me.user_name,
    "tools": tools,
    "databricks_cli": cli_version,
    "python": sys.version.split()[0],
    "databricks_sdk": sdk_version.__version__,
    "node_bootstrap_ms": node_ms,
    "wrapper_ms": round((time.time() - t0) * 1000),
}))

env = dict(os.environ)
env.update({
    "S1_RUN_KEY": run_key,
    "DATABRICKS_HOST": w.config.host,
    "DATABRICKS_AUTH_HEADER": auth_header,
    "PGHOST": pg_host,
    "PGDATABASE": pg_database,
    "PGUSER": me.user_name,
    "PGPASSWORD": pg_token,
})
# Jobs exec the file without setting __file__; the code object keeps the path.
import inspect  # noqa: E402

here = os.path.dirname(inspect.currentframe().f_code.co_filename)
rc = subprocess.run([node_bin, os.path.join(here, "worker.js")], env=env).returncode
if rc != 0:
    raise RuntimeError(f"worker exited with {rc}")
