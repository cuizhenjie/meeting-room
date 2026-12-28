import { serviceHeaders } from "./data.mjs";
import { isAuthId } from "./password.mjs";

const bucket = "meeting-attachments";

function validJob(job) {
  if (!isAuthId(job?.id) || typeof job.key !== "string") return false;
  if (job.kind === "auth") return isAuthId(job.key);
  const parts = job.key.split("/");
  return job.kind === "attachment" && parts.length === 2 && parts.every(isAuthId);
}

// All operations share a deadline. On timeout, a later run can retry the original
// immutable object key or Auth UUID without resolving a possibly reused email.
function workspaceRequest(cfg, fetchImpl) {
  const signal = AbortSignal.timeout(12000);
  return async (path, body) => {
    try {
      const response = await fetchImpl(cfg.supabaseUrl + path, {
        method: body ? "DELETE" : "GET",
        headers: { ...serviceHeaders(cfg.serviceKey), "Content-Type": "application/json" },
        body: JSON.stringify(body),
        redirect: "error",
        cache: "no-store",
        signal,
      });
      return { status: response.status, data: await response.json().catch(() => null) };
    } catch {
      return {};
    }
  };
}

async function removeUser(request, key) {
  const { status, data } = await request("/auth/v1/admin/users/" + key, { should_soft_delete: false });
  if (status === 404)
    return data?.error_code === "user_not_found" || data?.code === "user_not_found";
  // GoTrue responds with an empty JSON object after a hard delete.
  return status === 204 || (status === 200 && data !== null && typeof data === "object" &&
    !Array.isArray(data) && (data.id === key || Object.keys(data).length === 0));
}

async function alreadyMissing(request, key) {
  const { status, data } = await request("/storage/v1/object/info/authenticated/" + bucket + "/" + key);
  return (status === 400 || status === 404) &&
    (data?.code === "NoSuchKey" || (data?.error === "not_found" && data.message === "Object not found"));
}

// The request path always supplies the committed batch ID. Only the scheduled
// maintenance command intentionally passes null to work across all batches.
export async function cleanupAdmin({ cfg, rpc }, batchId, fetchImpl = fetch) {
  if (batchId !== null && !isAuthId(batchId)) throw new Error("无效清理批次");
  const { jobs, pending } = await rpc("mr_admin_cleanup_claim", { p_batch: batchId });
  if (!Array.isArray(jobs) || jobs.length > 50 || !jobs.every(validJob) ||
      !Number.isSafeInteger(pending) || pending < jobs.length)
    throw new Error("清理任务格式无效");
  const request = workspaceRequest(cfg, fetchImpl);
  const files = jobs.filter((job) => job.kind === "attachment");
  const completed = [];
  const remaining = jobs.filter((job) => job.kind === "auth" && !cfg.wecomEnabled);
  if (files.length) {
    const { status, data } = await request("/storage/v1/object/" + bucket, {
      prefixes: files.map((job) => job.key),
    });
    if (status === 200 && Array.isArray(data)) {
      // A partial response may mean either a failed delete or an already absent
      // file after an earlier acknowledgement was lost. Verify missing entries.
      const deleted = new Set(data.map((item) => item?.name));
      for (const file of files) {
        if (deleted.has(file.key)) completed.push(file.id);
        else remaining.push(file);
      }
    }
  }
  for (let i = 0; i < remaining.length; i += 4) {
    await Promise.all(remaining.slice(i, i + 4).map(async (job) => {
      const verify = job.kind === "auth" ? removeUser : alreadyMissing;
      if (await verify(request, job.key)) completed.push(job.id);
    }));
  }
  if (completed.length && await rpc("mr_admin_cleanup_done", { p_ids: completed }) !== true)
    throw new Error("未确认清理结果");
  return {
    removed: completed.length,
    failed: jobs.length - completed.length,
    pending: pending - completed.length,
  };
}
