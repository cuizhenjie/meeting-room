import { HttpError } from "./data.mjs";

export async function handle(run) {
  try {
    const value = await run();
    const response = value instanceof Response ? value : Response.json(value);
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch (err) {
    const known = err instanceof HttpError;
    if (!known) console.error("预约服务请求处理失败");
    return Response.json(
      { error: known ? err.message : "服务暂时不可用，请稍后重试" },
      {
        status: known ? err.status : 500,
        headers: { "Cache-Control": "private, no-store" },
      },
    );
  }
}
export async function jsonObject(request) {
  if (
    request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
    "application/json"
  ) {
    throw new HttpError(415, "请求须使用 JSON");
  }
  if (!request.body) throw new HttpError(400, "表单为空");
  let size = 0;
  const chunks = [],
    reader = request.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 16384) {
        void reader.cancel().catch(() => {});
        throw new HttpError(413, "表单内容过长");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString());
    if (value && typeof value === "object" && !Array.isArray(value))
      return value;
  } catch {}
  throw new HttpError(400, "表单格式无效");
}
