import { getServices } from "../lib/context.mjs";
import { drainNotifications } from "../lib/data.mjs";
try {
  const { rpc, wecom } = getServices();
  const { delivered, failed } = await drainNotifications(rpc, wecom);
  console.log("已发送 " + delivered + " 条，待重试 " + failed + " 条");
  if (failed) process.exitCode = 1;
} catch {
  console.error("通知队列暂不可用，请检查服务端配置");
  process.exitCode = 1;
}
