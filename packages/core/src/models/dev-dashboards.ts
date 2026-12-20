// Dev dashboards (decisions 80 and 81): one per issue and dashboard file, made by the build agent
// as the app's service principal and found again by name, so no ID is stored.
import type { EngineWorkspace } from "../engine.ts";

/** Where dev dashboards live: a shared folder, because a service principal's home is not documented. */
export const DEV_DASHBOARD_FOLDER = "/Shared/grain/dev-dashboards";

/** A dev dashboard's name: one per issue and dashboard file. */
export const devDashboardName = (issueKey: string, title: string) => `[${issueKey}] ${title}`;

/** Where a dashboard opens in the workspace: its published version, or the draft in the editor. */
export const dashboardUrl = (workspaceUrl: string, id: string, published = true) =>
  `${workspaceUrl.replace(/\/+$/, "")}/dashboardsv3/${encodeURIComponent(id)}${published ? "/published" : ""}`;

/** Every dashboard the caller can see, not in the trash, whose display name passes `match`. */
export async function listDashboards(
  ws: EngineWorkspace,
  match: (displayName: string) => boolean,
): Promise<{ id: string; name: string }[]> {
  const found: { id: string; name: string }[] = [];
  let token = "";
  for (let page = 0; page < 50; page++) {
    const res = await ws.call<{
      dashboards?: { dashboard_id: string; display_name?: string; lifecycle_state?: string }[];
      next_page_token?: string;
    }>(
      "GET",
      `/api/2.0/lakeview/dashboards?page_size=1000${token ? `&page_token=${encodeURIComponent(token)}` : ""}`,
    );
    for (const d of res.dashboards ?? [])
      if (d.display_name !== undefined && match(d.display_name) && d.lifecycle_state !== "TRASHED")
        found.push({ id: d.dashboard_id, name: d.display_name });
    if (!res.next_page_token) break;
    token = res.next_page_token;
  }
  return found;
}
