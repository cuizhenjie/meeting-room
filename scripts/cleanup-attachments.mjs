import { readWorkspaceConfig } from "../lib/config.mjs";
import { createRpc } from "../lib/data.mjs";
import { cleanupFiles } from "../lib/attachments.mjs";

try {
  const cfg = readWorkspaceConfig();
  const { removed } = await cleanupFiles({ cfg, rpc: createRpc(cfg) });
  console.log("已回收暂存附件 " + removed + " 个（单次最多 50 个）");
} catch {
  console.error("附件回收未完成，请检查 Workspace 权限及 Storage 配置后重试");
  process.exitCode = 1;
}
