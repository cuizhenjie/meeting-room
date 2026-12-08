const apiRoot = "https://qyapi.weixin.qq.com/cgi-bin/";
const expiredTokenCodes = new Set([40014, 42001]);
const noticeLabels = new Map([
  ["pending", "有新的会议室预约待审批。"],
  ["approved", "会议室预约已通过审批。"],
  ["rejected", "会议室预约已被驳回。"],
  ["proposed", "请查看会议室协调方案。"],
  ["cancelled", "会议室预约已取消。"],
  ["预约待审批", "有新的会议室预约待审批。"],
  ["预约已通过", "会议室预约已通过审批。"],
  ["预约已驳回", "会议室预约已被驳回。"],
  ["负责人建议改期，请确认", "负责人建议调整时段，请确认新的会议时间。"],
  ["申请人已确认改期", "申请人已确认新的会议时间。"],
  ["申请人已拒绝改期，预约已取消", "申请人已拒绝调整时段，会议室预约已取消。"],
  ["预约已取消", "会议室预约已取消。"],
]);

function singleMember(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 128 &&
    !/[|/\\\s\u0000-\u001f\u007f]/u.test(value) &&
    value.toLowerCase() !== "@all"
  );
}

function checkResult(body, operation) {
  if (body.errcode !== 0) {
    const code = Number.isSafeInteger(body.errcode)
      ? String(body.errcode)
      : "格式异常";
    throw new Error(`企业微信${operation}失败（${code}）`);
  }
}

export function createWecom({
  corpId,
  agentId,
  secret,
  publicOrigin,
  fetchImpl = fetch,
}) {
  const agent = Number(agentId);
  if (!corpId || !secret || !Number.isSafeInteger(agent) || agent <= 0) {
    throw new Error("企业微信自建应用配置不完整");
  }
  let origin;
  try {
    const url = new URL(publicOrigin);
    const localhost = ["localhost", "127.0.0.1", "[::1]"].includes(
      url.hostname,
    );
    if (
      (url.protocol !== "https:" && !(url.protocol === "http:" && localhost)) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    ) {
      throw new Error();
    }
    origin = url.origin;
  } catch {
    throw new Error("PUBLIC_ORIGIN 需设为应用的 HTTPS 站点地址");
  }

  async function request(endpoint, params, payload) {
    const url = new URL(endpoint, apiRoot);
    url.search = new URLSearchParams(params).toString();
    const options = {
      signal: AbortSignal.timeout(8000),
      redirect: "error",
      cache: "no-store",
    };
    if (payload !== undefined) {
      Object.assign(options, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    }
    let response;
    try {
      response = await fetchImpl(url.toString(), options);
    } catch {
      // Transport errors may include the request URL with credentials.
      throw new Error("企业微信接口连接失败或超时");
    }
    if (!response.ok) throw new Error(`企业微信接口 HTTP ${response.status}`);
    try {
      const body = await response.json();
      if (!body || typeof body !== "object" || Array.isArray(body))
        throw new Error();
      return body;
    } catch {
      throw new Error("企业微信接口未返回有效的 JSON 对象");
    }
  }

  let token = null;
  let pendingToken = null;
  async function tokenForRequest() {
    if (token && token.expiresAt > Date.now()) return token;
    if (pendingToken) return pendingToken;
    pendingToken = (async () => {
      const result = await request("gettoken", {
        corpid: corpId,
        corpsecret: secret,
      });
      checkResult(result, "应用凭证获取");
      if (
        typeof result.access_token !== "string" ||
        !result.access_token ||
        !Number.isFinite(result.expires_in) ||
        result.expires_in <= 0
      ) {
        throw new Error("企业微信应用凭证无效");
      }
      const lifetime = result.expires_in * 1000;
      token = {
        value: result.access_token,
        expiresAt: Date.now() + lifetime - Math.min(60000, lifetime / 10),
      };
      return token;
    })().finally(() => {
      pendingToken = null;
    });
    return pendingToken;
  }

  async function authenticated(endpoint, operation, params, payload) {
    let credential = await tokenForRequest();
    const invoke = () =>
      request(endpoint, { ...params, access_token: credential.value }, payload);
    let result = await invoke();
    if (expiredTokenCodes.has(result.errcode)) {
      if (token === credential) token = null;
      credential = await tokenForRequest();
      result = await invoke();
    }
    checkResult(result, operation);
    return result;
  }

  return {
    corpId,
    authorizeUrl(state) {
      if (typeof state !== "string" || !/^[A-Za-z0-9_-]{1,128}$/u.test(state)) {
        throw new Error("OAuth state 无效");
      }
      const url = new URL(
        "https://open.weixin.qq.com/connect/oauth2/authorize",
      );
      url.search = new URLSearchParams({
        appid: corpId,
        redirect_uri: new URL("/auth/callback", origin).href,
        response_type: "code",
        scope: "snsapi_base",
        state,
        agentid: String(agent),
      }).toString();
      url.hash = "wechat_redirect";
      return url.toString();
    },

    async identity(code) {
      if (typeof code !== "string" || !code || code.length > 512)
        throw new Error("OAuth code 无效");
      const result = await authenticated("auth/getuserinfo", "成员识别", {
        code,
      });
      if (!singleMember(result.userid)) throw new Error("仅限本企业成员访问");
      return result.userid;
    },

    async sendNotice(recipient, bookingId, text) {
      if (!singleMember(recipient)) throw new Error("收件人须为单个企业成员");
      if (
        typeof bookingId !== "string" ||
        !bookingId ||
        bookingId.length > 128
      ) {
        throw new Error("预约编号无效");
      }
      const link = new URL("/", origin);
      link.searchParams.set("booking", bookingId);
      // Never copy arbitrary request fields, contact names or reasons into a card preview.
      const label = typeof text === "string" ? text.split(" · ", 1)[0] : "";
      const description =
        noticeLabels.get(label) || "会议室预约有更新，请进入应用查看。";
      const result = await authenticated(
        "message/send",
        "应用通知",
        {},
        {
          touser: recipient,
          agentid: agent,
          msgtype: "textcard",
          textcard: {
            title: "会议室预约",
            description,
            url: link.href,
            btntxt: "查看预约",
          },
        },
      );
      if (result.invaliduser?.length || result.unlicenseduser?.length) {
        throw new Error(
          "企业微信通知未送达该成员，请核对应用可见范围和成员帐号",
        );
      }
    },
  };
}
