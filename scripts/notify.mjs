import { getServices } from "../lib/context.mjs";
import { drainNotifications } from "../lib/data.mjs";
try {
  const { rpc, wecom } = getServices();
  if (wecom) {
    const { delivered, failed } = await drainNotifications(rpc, wecom);
    console.log("已发送 " + delivered + " 条，待重试 " + failed + " 条");
    if (failed) process.exitCode = 1;
  } else {
    console.log("企业微信通知未启用，已跳过队列处理");
  }
} catch {
  console.error("通知队列暂不可用，请检查服务端配置");
  process.exitCode = 1;
}
