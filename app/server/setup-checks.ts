// Setup's workspace checks (M6, decision 68): what the agents will need, checked as the app's service
// principal before an agent fails on it. Each check reads only: the warehouse, the dev catalog, the
// prod schema the agents read, and the model endpoint.
import type { GrainConfig } from "@grain/core";
import type { Api } from "./agent-jobs.ts";

export interface SetupCheck {
  label: string;
  ok: boolean;
  detail: string;
}

const reason = (err: unknown) => {
  const e = err as { status?: number; message?: string };
  if (e.status === 404) return "not found, or not visible to the app's service principal";
  if (e.status === 403) return "the app's service principal has no access";
  return e.message ?? "could not be checked";
};

export async function workspaceChecks(
  api: Api,
  config: GrainConfig,
  modelEndpoint: string | null,
): Promise<SetupCheck[]> {
  const { warehouse, environments } = config.analytical;
  const prod = environments.prod.schema
    ? `${environments.prod.catalog}.${environments.prod.schema}`
    : environments.prod.catalog;

  const warehouseCheck = async (): Promise<SetupCheck> => {
    const label = "SQL warehouse";
    try {
      const { warehouses = [] } = await api<{ warehouses?: { id: string; name: string; state?: string }[] }>(
        "GET",
        "/api/2.0/sql/warehouses",
      );
      const found = warehouses.find(
        (w) => w.id === warehouse || w.name.toLowerCase() === warehouse.toLowerCase(),
      );
      if (!found)
        return {
          label,
          ok: false,
          detail: `${warehouse}: not visible to the app's service principal. Grant it CAN USE on the warehouse, or fix analytical.warehouse.`,
        };
      return {
        label,
        ok: true,
        detail: `${found.name}${found.state ? `, ${found.state.toLowerCase()}` : ""}`,
      };
    } catch (err) {
      return { label, ok: false, detail: `${warehouse}: ${reason(err)}` };
    }
  };

  const get = async (label: string, path: string, name: string, fix: string): Promise<SetupCheck> => {
    try {
      await api("GET", path);
      return { label, ok: true, detail: name };
    } catch (err) {
      return { label, ok: false, detail: `${name}: ${reason(err)}. ${fix}` };
    }
  };

  const modelCheck = async (): Promise<SetupCheck> => {
    const label = "Model endpoint";
    if (!modelEndpoint)
      return {
        label,
        ok: false,
        detail: "Not set: the agents that write and review need one. See docs/deploy.md.",
      };
    try {
      const ep = await api<{ state?: { ready?: string } }>(
        "GET",
        `/api/2.0/serving-endpoints/${encodeURIComponent(modelEndpoint)}`,
      );
      const ready = ep.state?.ready;
      return {
        label,
        ok: ready === undefined || ready === "READY",
        detail: `${modelEndpoint}${ready ? `, ${ready.toLowerCase().replace("_", " ")}` : ""}`,
      };
    } catch (err) {
      return { label, ok: false, detail: `${modelEndpoint}: ${reason(err)}` };
    }
  };

  return Promise.all([
    warehouseCheck(),
    get(
      "Dev catalog",
      `/api/2.1/unity-catalog/catalogs/${encodeURIComponent(environments.dev.catalog)}`,
      environments.dev.catalog,
      "Run step 8 of docs/deploy.md.",
    ),
    get(
      "Prod (read only)",
      environments.prod.schema
        ? `/api/2.1/unity-catalog/schemas/${encodeURIComponent(prod)}`
        : `/api/2.1/unity-catalog/catalogs/${encodeURIComponent(prod)}`,
      prod,
      "Run step 8 of docs/deploy.md with your prod schema.",
    ),
    modelCheck(),
  ]);
}
