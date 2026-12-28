import { cleanupAdmin } from "../lib/admin-cleanup.mjs";
import { readWorkspaceConfig } from "../lib/config.mjs";
import { createRpc } from "../lib/data.mjs";

try {
  const cfg = readWorkspaceConfig();
  const { removed, failed, pending } = await cleanupAdmin({ cfg, rpc: createRpc(cfg) }, null);
  console.log(`已完成 ${removed} 项管理员关联清理，剩余 ${pending} 项（含延迟任务，单次最多 50 项）`);
  if (failed) {
    console.error(`本次有 ${failed} 项未确认，请核对 Auth、Storage 权限并稍后重试`);
    process.exitCode = 1;
  }
} catch {
  console.error("管理员关联清理未完成，请检查工作区配置和迁移后重试");
  process.exitCode = 1;
}
