import { promisify } from "node:util";
import assert from "node:assert/strict";
import https from "node:https";
import http from "node:http";
import net from "node:net";
import { execFile, spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { randomBytes } from "node:crypto";
import { gateway } from "./gateway.mjs";
import { runScenarios } from "./scenarios.mjs";
import { runAdminScenarios } from "./admin-scenarios.mjs";
import { runAdminUxScenarios } from "./admin-ux-scenarios.mjs";
import { runScheduleScenarios } from "./schedule-scenarios.mjs";
import { runPasswordScenarios, runCutoverScenarios } from "./password-scenarios.mjs";
import { runWeComSuperAdminScenarios } from "./super-admin-scenarios.mjs";
import { runGuestScenarios } from "./guest-scenarios.mjs";
import { runGuestUI } from "./guest-ui.mjs";
import { runSelectionScenarios } from "./selection-scenarios.mjs";
import { runMobileScrollScenarios } from "./mobile-scroll-scenarios.mjs";

const passwordMode = process.argv.includes("--password");
const phase = process.argv.includes("--cutover") ? "cutover" : passwordMode ? "password" : "wecom";
const moduleName = process.env.PLAYWRIGHT_MODULE || "playwright";
const { chromium } = await import(moduleName);
const secrets = {
  serviceKey: "sb_secret_" + randomBytes(20).toString("hex"),
  appSecret: "test-" + randomBytes(20).toString("hex"),
  anonKey: "sb_publishable_" + randomBytes(20).toString("hex"),
  token: randomBytes(20).toString("hex"),
  session: randomBytes(32).toString("hex"),
};
const fixture = await gateway(secrets);
const local = net.createServer();
await new Promise((r) => local.listen(0, "127.0.0.1", r));
const port = local.address().port;
await new Promise((r) => local.close(r));
const loc = "http://127.0.0.1:" + port;
const work = process.env.TEST_WORK;
const tls = https.createServer(
  {
    key: await readFile(work + "/key.pem"),
    cert: await readFile(work + "/cert.pem"),
  },
  (req, res) => {
    const address = new URL(req.url, "https://" + req.headers.host);
    if (address.pathname === "/__fixture/wecom/authorize") {
      const redirect = new URL(address.searchParams.get("redirect_uri"));
      assert.equal(redirect.origin, origin);
      assert.equal(address.searchParams.get("scope"), "snsapi_base");
      const id = req.headers.cookie
        ?.split(";")
        .map((c) => c.trim())
        .find((c) => c.startsWith("test_issuer="))
        ?.split("=")[1];
      const state = address.searchParams.get("state");
      assert.ok(id && state?.length >= 20);
      redirect.searchParams.set("state", state);
      redirect.searchParams.set("code", id);
      res.writeHead(302, {
        Location: redirect.href,
        "Cache-Control": "no-store",
      });
      return res.end();
    }
    const upstream = http.request(
      loc + req.url,
      {
        method: req.method,
        headers: {
          ...req.headers,
          "x-forwarded-proto": "https",
          "x-forwarded-host": req.headers.host,
        },
      },
      (r) => {
        const h = { ...r.headers };
        if (h.location) {
          const target = new URL(h.location, origin);
          if (target.origin === "https://open.weixin.qq.com") {
            assert.equal(target.pathname, "/connect/oauth2/authorize");
            h.location = origin + "/__fixture/wecom/authorize" + target.search;
          }
        }
        res.writeHead(r.statusCode, h);
        r.pipe(res);
      },
    );
    upstream.on("error", () => {
      res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
  },
);
await new Promise((r) => tls.listen(0, "127.0.0.1", r));
const origin = "https://127.0.0.1:" + tls.address().port;
const childEnv = {
  ...process.env,
  NODE_OPTIONS: "--require=" + resolve("tests/integration/redirect-fetch.cjs"),
  NODE_ENV: "production",
  NEXT_TELEMETRY_DISABLED: "1",
  MEETING_FIXTURE_ORIGIN: fixture.origin,
  // Shadow inherited config, including aliases: this runner must always use its local gateway.
  NEXT_PUBLIC_SUPABASE_URL: passwordMode ? "https://meeting-test.supabase.invalid" : "",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: passwordMode ? secrets.anonKey : "",
  NEXT_PUBLIC_SUPABASE_SERVICE_ROLE: passwordMode ? secrets.serviceKey : "",
  SUPABASE_URL: passwordMode ? "" : "https://meeting-test.supabase.invalid",
  SUPABASE_SERVICE_ROLE_KEY: passwordMode ? "" : secrets.serviceKey,
  SUPABASE_BASE_URL: "",
  SUPABASE_ANON_KEY: "",
  SUPABASE_SERVICE_KEY: "",
  SERVICE_ROLE_KEY: "",
  PUBLIC_ORIGIN: passwordMode ? "" : origin,
  SESSION_SECRET: passwordMode ? "" : secrets.session,
  WECOM_CORP_ID: passwordMode ? "" : "fake-enterprise",
  WECOM_AGENT_ID: passwordMode ? "" : "1001",
  WECOM_APP_SECRET: passwordMode ? "" : secrets.appSecret,
};
const next = spawn(
  process.execPath,
  [
    "node_modules/next/dist/bin/next",
    "start",
    "-H",
    "127.0.0.1",
    "-p",
    String(port),
  ],
  {
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
  },
);
let logs = "";
next.stdout.on("data", (s) => {
  logs = (logs + s).slice(-20000);
});
next.stderr.on("data", (s) => {
  logs = (logs + s).slice(-20000);
});
const browserErrors = [];
const consoleErrors = [];
const httpFailures = new Set();
const leakedUrls = [];
const captured = [];
const expectedAdminFaults = [];
const adminServerFailures = [];
const faultByRequest = new WeakMap();
const pageIds = new WeakMap();
let nextPageId = 0;
let diagnosticOrder = 0;
function expectAdminFault(page, request, status, reason) {
  assert.equal(request.url(), origin + "/api/admin");
  assert.ok(["GET", "POST"].includes(request.method()));
  assert.ok([502, 503].includes(status));
  assert.ok(reason && pageIds.has(page));
  assert.equal(faultByRequest.has(request), false, "fault request registered twice");
  const fault = {
    pageId: pageIds.get(page), method: request.method(), url: request.url(),
    status, reason, registeredAt: ++diagnosticOrder, observed: false, consoleMatched: false,
  };
  expectedAdminFaults.push(fault);
  faultByRequest.set(request, fault);
}
let browser;
let passed = false;
let failure;
const artifacts = process.env.TEST_ARTIFACT_DIR
  ? resolve(process.env.TEST_ARTIFACT_DIR, phase) : null;
const redact = (value) => Object.values(secrets)
  .reduce((text, secret) => text.replaceAll(secret, "[fixture-secret]"), String(value));
try {
  let ready = false;
  for (let i = 0; i < 120; i++) {
    if (next.exitCode !== null) break;
    try {
      const response = await fetch(loc + "/health");
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {}
    await sleep(250);
  }
  assert.ok(ready, "Next production server did not answer /health");
  const favicon = await fetch(loc + "/favicon.ico");
  assert.equal(favicon.status, 200, "legacy favicon path resolves");
  assert.match(favicon.headers.get("content-type"), /image\/svg\+xml/);
  assert.match(await favicon.text(), /<svg\b/);
  await promisify(execFile)(process.execPath, ["scripts/check-workspace.mjs"], { env: childEnv });
  console.log("PASS read-only workspace preflight against migrated RPCs and bucket settings");
  browser = await chromium.launch({
    executablePath: process.env.BROWSER_BINARY || undefined,
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--no-zygote",
      "--no-proxy-server",
      "--disable-gpu",
    ],
  });
  async function session(userid, target = "/", mobile = false) {
    const ctx = await browser.newContext({
      ignoreHTTPSErrors: true,
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
      isMobile: mobile,
      hasTouch: mobile,
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1440, height: 900 },
    });
    if (!passwordMode && userid) await ctx.addCookies([
      {
        name: "test_issuer",
        value: userid,
        url: origin,
        httpOnly: true,
        secure: true,
      },
    ]);
    const page = await ctx.newPage();
    const pageId = ++nextPageId;
    pageIds.set(page, pageId);
    page.on("pageerror", (e) => browserErrors.push(e.message));
    page.on("console", (entry) => {
      if (entry.type() === "error") {
        consoleErrors.push({ text: entry.text(), url: entry.location().url, pageId, order: ++diagnosticOrder });
      }
    });
    page.on("request", (req) => {
      const u = new URL(req.url());
      if (![origin, "https://open.weixin.qq.com", "data:"].includes(u.origin))
        leakedUrls.push(u.origin);
    });
    page.on("response", (r) => {
      const url = new URL(r.url());
      if (r.status() >= 400) httpFailures.add(r.status() + " " + r.url());
      if (url.origin === origin && url.pathname === "/api/admin" && r.status() >= 500) {
        const fault = faultByRequest.get(r.request());
        adminServerFailures.push({ pageId, method: r.request().method(), status: r.status(), expected: Boolean(fault) });
        if (fault) {
          fault.observed = true;
          fault.actualStatus = r.status();
          fault.responseAt = ++diagnosticOrder;
        }
      }
      if (
        url.origin === origin &&
        (url.pathname.endsWith(".js") ||
          ["/", "/calendar", "/admin", "/guest", "/auth/login", "/api/guest/bootstrap", "/api/bootstrap", "/api/admin"].includes(url.pathname) ||
          url.pathname.startsWith("/api/admin/") ||
          url.pathname.startsWith("/rooms/"))
      ) {
        captured.push(r.body().catch(() => Buffer.alloc(0)));
      }
    });
    await page.goto(origin + target, { waitUntil: "networkidle" });
    if (!passwordMode && userid && new URL(page.url()).pathname === "/auth/login") {
      await Promise.all([
        page.waitForURL(url => url.pathname !== "/auth/login" && url.pathname !== "/auth/start"
          && !url.pathname.startsWith("/__fixture/"), { waitUntil: "networkidle" }),
        page.getByRole("link", { name: "企业微信登录", exact: true }).click(),
      ]);
    }
    return page;
  }
  const cleanup = () =>
    promisify(execFile)(process.execPath, ["scripts/cleanup-attachments.mjs"], {
      env: childEnv,
    });
  if (process.argv.includes("--cutover")) {
    await runCutoverScenarios({ session, fixture, origin, childEnv });
  } else if (passwordMode) {
    await runPasswordScenarios({ session, fixture, origin, childEnv });
    await runGuestScenarios({ session, origin });
  } else {
    await runScenarios({ session, fixture, origin, cleanup });
    await runScheduleScenarios({ session, origin });
    await runMobileScrollScenarios({ session, origin });
    await runSelectionScenarios({ session, origin });
    await runAdminScenarios({ session, origin });
    await runAdminUxScenarios({ session, origin, expectAdminFault });
    await runGuestUI({ session, origin });
    const member = await session("test_admin_b", "/admin");
    await runWeComSuperAdminScenarios({ page: member, fixture, origin });
    await member.getByRole("button", { name: "退出登录", exact: true }).click();
    await member.waitForURL(origin + "/auth/login");
    assert.ok(!(await member.context().cookies()).some(c => c.name === "__Host-room_session" || c.name === "__Host-room_flow"));
    assert.equal((await member.context().request.get(origin + "/api/admin")).status(), 401);
    const requestsAfterLogout = fixture.state.wecomRequests;
    await member.goto(origin + "/admin");
    await member.waitForURL(url => url.pathname === "/auth/login" && url.searchParams.get("next") === "/admin");
    assert.equal(await member.getByRole("link", { name: "企业微信登录", exact: true }).isVisible(), true);
    assert.equal(fixture.state.wecomRequests, requestsAfterLogout);
    await member.context().close();
    console.log("PASS WeCom admin logout stays signed out when returning to protected pages");
  }
  assert.deepEqual(fixture.state.errors, []);
  assert.deepEqual(browserErrors, []);
  assert.ok(adminServerFailures.every((failure) => failure.expected),
    "unregistered admin server failure: " + JSON.stringify(adminServerFailures));
  for (const fault of expectedAdminFaults) {
    assert.equal(fault.observed, true, "injected response was not observed: " + fault.reason);
    assert.equal(fault.actualStatus, fault.status, fault.reason);
  }
  const unexpectedConsole = consoleErrors.filter(({ text, url, pageId, order }) => {
    const status = /^Failed to load resource: the server responded with a status of (\d{3})\b/.exec(text)?.[1];
    if (!status || !url || !httpFailures.has(status + " " + url)) return true;
    const source = new URL(url);
    if (source.origin !== origin) return true;
    const path = source.pathname;
    if (passwordMode && path === "/api/bootstrap") return status !== "401";
    // These failures are exercised explicitly by the delegated-access, conflict,
    // invalid file and lost-acknowledgment cases above.
    if (path === "/auth/callback") {
      return !(status === "403" && source.searchParams.get("code") === "absent-user");
    }
    if (path === "/api/admin") {
      if (["400", "403", "409"].includes(status)) return false;
      // Faults are registered by the intercepted Request, not by endpoint/status alone.
      // Each observed injected response can account for at most one console entry
      // from that same page. Other admin 5xx responses fail the assertion above.
      const fault = expectedAdminFaults.find((item) => item.observed && !item.consoleMatched
        && item.pageId === pageId && item.url === url && String(item.status) === status
        && order > item.registeredAt);
      if (!fault) return true;
      fault.consoleMatched = true;
      return false;
    }
    if (path === "/api/bootstrap") return !["401", "403"].includes(status);
    if (path === "/api/bookings") return status !== "409";
    if (/^\/api\/bookings\/[\w-]+\/actions$/.test(path)) return status !== "403";
    return !(/^\/api\/bookings\/[\w-]+\/attachments(?:\/[\w-]+)?$/.test(path)
      && ["400", "403", "409", "415", "502", "503"].includes(status));
  });
  assert.deepEqual(unexpectedConsole, [], "unexpected browser console error");
  console.log("Browser diagnostics: no uncaught exceptions or unexpected console errors; matched " +
    consoleErrors.length + " intentionally failed HTTP responses");
  assert.deepEqual(leakedUrls, []);
  const responses = await Promise.all(captured);
  for (const body of responses)
    for (const sample of Object.values(secrets))
      assert.equal(body.includes(sample), false);
  console.log(
    "PASS rendered responses and client scripts contain no fixture service/WeCom secrets; browser used only application and authorization endpoints",
  );
  passed = true;
} catch (error) {
  failure = redact(error.stack || error.message || error);
  if (artifacts && browser) {
    try {
      await mkdir(artifacts, { recursive: true });
      const pages = browser.contexts().flatMap((context) => context.pages()).filter((page) => !page.isClosed());
      for (const [index, page] of pages.slice(-6).entries()) {
        await page.screenshot({ path: resolve(artifacts, `failure-${index + 1}.png`), fullPage: true, timeout: 5000 })
          .catch(() => {});
      }
    } catch (artifactError) {
      console.error("Failure screenshot could not be saved:", artifactError.message);
    }
  }
  console.error(redact(logs));
  if (fixture.state.errors.length) console.error(fixture.state.errors);
  throw error;
} finally {
  if (artifacts) {
    try {
      await mkdir(artifacts, { recursive: true });
      await writeFile(resolve(artifacts, "next.log"), redact(logs));
      await writeFile(resolve(artifacts, "result.json"), redact(JSON.stringify({
        phase, passed, checkedAt: new Date().toISOString(), failure,
        browserErrors, consoleErrors, httpFailures: [...httpFailures],
        expectedAdminFaults, adminServerFailures,
        unexpectedOrigins: leakedUrls, fixtureErrors: fixture.state.errors,
      }, null, 2)) + "\n");
    } catch (artifactError) {
      console.error("Integration evidence could not be saved:", artifactError.message);
    }
  }
  if (browser) await browser.close();
  next.kill("SIGTERM");
  tls.closeAllConnections();
  fixture.server.closeAllConnections();
  await Promise.all([
    new Promise((r) => tls.close(r)),
    new Promise((r) => fixture.server.close(r)),
  ]);
}
