import http from "node:http";
import { execFile } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import assert from "node:assert/strict";

const run = promisify(execFile);
export async function query(sql) {
  const { stdout } = await run("psql", [
    "-XqAt",
    "-v",
    "ON_ERROR_STOP=1",
    "--set=VERBOSITY=verbose",
    "-c",
    sql,
  ]);
  return stdout.trim();
}
function json(res, code, data) {
  res.writeHead(code, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}
const argumentTypes = new Set([
  "integer",
  "bigint",
  "text",
  "jsonb",
  "uuid",
  "boolean",
]);
function literal(value, type) {
  assert.ok(
    argumentTypes.has(type),
    "unrecognized test RPC argument type " + type,
  );
  if (value === null) return "NULL::" + type;
  const bytes = Buffer.from(
    typeof value === "object" ? JSON.stringify(value) : String(value),
  );
  return (
    "convert_from(decode('" +
    bytes.toString("hex") +
    "','hex'),'UTF8')::" +
    type
  );
}
async function rpcDescription() {
  const result = await query(`select coalesce(jsonb_agg(jsonb_build_object(
    'name',p.proname,'keys',p.proargnames,
    'types',(select jsonb_agg(t::regtype::text order by ord) from unnest(p.proargtypes::oid[]) with ordinality as args(t,ord))
  )),'[]'::jsonb) from pg_proc p join pg_namespace ns on ns.oid=p.pronamespace
  where ns.nspname='public' and p.proname like 'mr_%'`);
  return new Map(JSON.parse(result).map((item) => [item.name, {
    ...item, keys: item.keys || [], types: item.types || [],
  }]));
}
export async function gateway({ serviceKey, appSecret, token, anonKey }) {
  const functions = await rpcDescription();
  const authKey = randomBytes(32);
  const authTokens = new Map();
  const state = {
    objects: new Map(),
    notices: [],
    wecomRequests: 0,
    notificationClaims: 0,
    authAccounts: new Map(),
    passwordRequests: 0,
    authWriteRequests: 0,
    errors: [],
    uploads: 0,
    downloads: 0,
  };
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      const data = [];
      for await (const chunk of req) data.push(chunk);
      const body = Buffer.concat(data);
      if (url.pathname === "/auth/v1/settings") {
        assert.equal(req.method, "GET");
        assert.equal(req.headers.apikey, anonKey);
        return json(res, 200, { external: { email: true } });
      }
      if (url.pathname === "/auth/v1/token") {
        assert.equal(url.searchParams.get("grant_type"), "password");
        assert.equal(req.method, "POST");
        assert.equal(req.headers.apikey, anonKey);
        state.passwordRequests++;
        const { email, password } = JSON.parse(body);
        const account = state.authAccounts.get(email);
        if (!account || account.password !== password)
          return json(res, 400, { error_code: "invalid_credentials", msg: "Invalid login credentials" });
        const sessionId = randomUUID();
        await query(`insert into auth.sessions(id,user_id) values
          (${literal(sessionId, "uuid")},${literal(account.user.id, "uuid")})`);
        const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
        const claims = encode({ sub: account.user.id, session_id: sessionId });
        const signed = encode({ alg: "HS256", typ: "JWT" }) + "." + claims;
        const accessToken = signed + "." + createHmac("sha256", authKey).update(signed).digest("base64url");
        authTokens.set("Bearer " + accessToken, { sessionId, account });
        return json(res, 200, {
          access_token: accessToken,
          refresh_token: "fixture-refresh-token",
          token_type: "bearer",
          expires_in: 3600,
          user: account.user,
        });
      }
      if (url.pathname === "/auth/v1/admin/users") {
        state.authWriteRequests++;
        assert.equal(req.method, "POST");
        assert.equal(req.headers.apikey, serviceKey);
        const input = JSON.parse(body);
        assert.deepEqual(Object.keys(input).sort(), ["email", "email_confirm", "password"]);
        assert.equal(input.email_confirm, true);
        const email = input.email.toLowerCase();
        if (state.authAccounts.has(email))
          return json(res, 422, { error_code: "email_exists" });
        const user = { id: randomUUID(), email, app_metadata: {} };
        await query(`insert into auth.users(id,email) values
          (${literal(user.id, "uuid")},${literal(email, "text")})`);
        state.authAccounts.set(email, { password: input.password, user });
        return json(res, 200, user);
      }
      const adminUser = url.pathname.match(/^\/auth\/v1\/admin\/users\/([a-f0-9-]{36})$/);
      if (adminUser || url.pathname === "/auth/v1/user") {
        state.authWriteRequests++;
        const input = JSON.parse(body);
        let account, keep;
        const deleting = adminUser && req.method === "DELETE";
        if (!deleting) assert.equal(req.method, "PUT");
        if (adminUser) {
          assert.equal(req.headers.apikey, serviceKey);
          if (deleting) assert.deepEqual(input, { should_soft_delete: false });
          else assert.deepEqual(Object.keys(input), ["password"]);
          account = [...state.authAccounts.values()].find(({ user }) => user.id === adminUser[1]);
          if (!account) return json(res, 404, { error_code: "user_not_found" });
        } else {
          assert.equal(req.headers.apikey, anonKey);
          assert.deepEqual(Object.keys(input).sort(), ["current_password", "password"]);
          const current = authTokens.get(req.headers.authorization);
          if (!current || input.current_password !== current.account.password)
            return json(res, 401, { error_code: "invalid_credentials" });
          ({ account, sessionId: keep } = current);
        }
        // Only a self-service password change retains the authorizing session.
        const id = literal(account.user.id, "uuid");
        await query(`delete from auth.sessions where user_id=${id}
          and id is distinct from ${literal(keep ?? null, "uuid")};
          ${deleting ? "delete from auth.users where id=" + id : ""}`);
        for (const [key, record] of authTokens) {
          if (record.account === account && record.sessionId !== keep) authTokens.delete(key);
        }
        if (deleting) state.authAccounts.delete(account.user.email);
        else account.password = input.password;
        return json(res, 200, account.user);
      }
      if (url.pathname.startsWith("/wecom/cgi-bin/")) {
        state.wecomRequests++;
        if (url.pathname.endsWith("/gettoken")) {
          assert.equal(url.searchParams.get("corpsecret"), appSecret);
          return json(res, 200, {
            errcode: 0,
            access_token: token,
            expires_in: 7200,
          });
        }
        assert.equal(url.searchParams.get("access_token"), token);
        if (url.pathname.endsWith("/getuserinfo")) {
          const id = url.searchParams.get("code");
          assert.ok(/^replace_(employee|manager)_[ab]$|^absent-user$|^test_admin(?:_b)?$|^desk-coordinator$|^wx-linked-employee$/.test(id));
          return json(res, 200, { errcode: 0, userid: id });
        }
        if (url.pathname.endsWith("/message/send")) {
          state.notices.push(JSON.parse(body));
          return json(res, 200, { errcode: 0 });
        }
        throw new Error("Unexpected enterprise endpoint " + url.pathname);
      }
      assert.equal(req.headers.apikey, serviceKey);
      if (url.pathname === "/storage/v1/bucket/meeting-attachments") {
        assert.equal(req.method, "GET");
        const metadata = await query("select row_to_json(b) from storage.buckets b where id='meeting-attachments'");
        return json(res, metadata ? 200 : 404, metadata ? JSON.parse(metadata) : {});
      }
      if (url.pathname.startsWith("/rest/v1/rpc/")) {
        assert.equal(req.method, "POST");
        const fn = functions.get(url.pathname.split("/").at(-1));
        assert.ok(
          fn && /^mr_[a-z_]+$/.test(fn.name),
          "unexpected RPC " + url.pathname,
        );
        if (fn.name === "mr_claim_wecom_notifications") state.notificationClaims++;
        const args = JSON.parse(body);
        assert.deepEqual(Object.keys(args).sort(), [...fn.keys].sort());
        const params = fn.keys.map((name, i) =>
          literal(args[name], fn.types[i]),
        );
        const result = await query(
          "set role service_role; select public." +
            fn.name +
            "(" +
            params.join(",") +
            ")::text",
        );
        return json(res, 200, result ? JSON.parse(result) : null);
      }
      const match = url.pathname.match(
        /^\/storage\/v1\/object\/(authenticated\/)?meeting-attachments(?:\/(.+))?$/,
      );
      if (!match) throw new Error("Unexpected Storage path " + url.pathname);
      const key = match[2];
      if (req.method === "POST" && key) {
        assert.ok(!match[1]);
        if (state.objects.has(key) && req.headers["x-upsert"] !== "true")
          return json(res, 409, { error: "Duplicate" });
        state.uploads++;
        state.objects.set(key, { body, mime: req.headers["content-type"] });
        if (state.onObjectWritten) {
          const paused = state.onObjectWritten;
          delete state.onObjectWritten;
          await paused();
        }
        if (state.loseNextUploadAcknowledgment) {
          state.loseNextUploadAcknowledgment = false;
          return json(res, 503, {
            error: "simulated gateway lost the write acknowledgment",
          });
        }
        return json(res, 200, { Key: "meeting-attachments/" + key });
      }
      if (req.method === "GET" && key && match[1]) {
        state.downloads++;
        const file = state.objects.get(key);
        if (!file) return json(res, 404, { error: "Object not found" });
        res.writeHead(200, {
          "Content-Type": file.mime,
          "Content-Length": file.body.length,
        });
        return res.end(file.body);
      }
      if (req.method === "DELETE" && !key) {
        const { prefixes } = JSON.parse(body);
        prefixes.forEach((name) => state.objects.delete(name));
        return json(
          res,
          200,
          prefixes.map((name) => ({ name })),
        );
      }
      throw new Error("Unexpected storage operation");
    } catch (error) {
      const match = error.stderr?.match(/ERROR:\s+(PT\d{3}):\s*([^\n]+)/);
      if (!match) state.errors.push(error.message);
      return json(res, match ? Number(match[1].slice(2)) : 500, {
        code: match?.[1] || "FIXTURE",
        message: match?.[2] || "Unexpected test fixture request",
      });
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    server,
    origin: "http://127.0.0.1:" + server.address().port,
    state,
  };
}
