import { appkitServerConfig } from "@databricks/appkit/tsdown";

// AppKit's preset keeps every bare import out of the bundle. Databricks Apps only installs and
// builds the deployed folder, so Grain's own workspace packages (@grain/*) must be compiled into
// the server output instead (decision 24).
const isGrainPackage = (id: string) => id.startsWith("@grain/") || /\/(packages|engines)\//.test(id);

export default appkitServerConfig((base) => {
  const external = base.external as (id: string) => boolean;
  return {
    ...base,
    unbundle: false,
    noExternal: [/^@grain\//],
    external: (id: string) => !isGrainPackage(id) && external(id),
  };
});
