export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function serviceHeaders(serviceKey) {
  const headers = { apikey: serviceKey };
  // Kong service_role JWTs use a Bearer token; newer opaque secret keys are carried in apikey.
  if (serviceKey.split(".").length === 3)
    headers.Authorization = "Bearer " + serviceKey;
  return headers;
}

export function createRpc({ supabaseUrl, serviceKey, fetchImpl = fetch }) {
  const headers = {
    ...serviceHeaders(serviceKey),
    "Content-Type": "application/json",
  };
  return async function rpc(name, args) {
    let response;
    try {
      response = await fetchImpl(supabaseUrl + "/rest/v1/rpc/" + name, {
        method: "POST",
        headers,
        cache: "no-store",
        redirect: "error",
        body: JSON.stringify(args),
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      throw new HttpError(503, "预约服务暂时未响应，请刷新后重试");
    }
    const data = await response.json().catch(() => null);
    if (response.ok && data !== null) return data;
    if (/^PT(400|403|404|409|413|415|422)$/.test(data?.code)) {
      throw new HttpError(Number(data.code.slice(2)), data.message);
    }
    if (data?.code === "23P01")
      throw new HttpError(409, "该会议室的时段已被占用");
    throw new HttpError(503, "预约数据服务暂不可用，请稍后重试");
  };
}

// One claim token per job prevents an old worker from acknowledging a newer lease.
export async function drainNotifications(rpc, wecom) {
  if (!wecom) return { delivered: 0, failed: 0 };
  let delivered = 0,
    failed = 0;
  for (let batch = 0; batch < 10; batch++) {
    const jobs = await rpc("mr_claim_wecom_notifications", { p_corp: wecom.corpId, p_limit: 8 });
    if (!jobs.length) break;
    await Promise.all(
      jobs.map(async (job) => {
        let error = null;
        try {
          await wecom.sendNotice(job.recipient, job.bookingId, job.text);
        } catch {
          error = "企业微信未确认送达";
        }
        const acknowledgment = await rpc("mr_finish_notification", {
          p_id: job.id,
          p_token: job.token,
          p_error: error,
        });
        if (error || !acknowledgment?.ok) failed++;
        else delivered++;
      }),
    );
  }
  return { delivered, failed };
}
