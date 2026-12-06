import { readConfig } from "./config.mjs";
import { createRpc } from "./data.mjs";
import { createWecom } from "./wecom.mjs";

let services;
export function getServices() {
  if (!services) {
    const cfg = readConfig();
    services = {
      cfg,
      rpc: createRpc(cfg),
      wecom: cfg.wecomEnabled ? createWecom(cfg) : null,
    };
  }
  return services;
}
