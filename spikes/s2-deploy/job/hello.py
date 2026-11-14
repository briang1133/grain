"""Spike S2 job: prove the bundle-deployed job runs, and as whom."""
from databricks.sdk import WorkspaceClient

me = WorkspaceClient().current_user.me()
print(f"S2 hello job ran as {me.user_name} ({me.display_name})")
