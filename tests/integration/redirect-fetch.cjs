// Test process preload. Redirect external service origins to the in-process fixture.
// Do not load this file in a deployed application.
const original = globalThis.fetch;
const fixtureOrigin = process.env.MEETING_FIXTURE_ORIGIN;
if (!fixtureOrigin || new URL(fixtureOrigin).hostname !== "127.0.0.1") {
  throw new Error("Integration fixture must be listening on loopback");
}
globalThis.fetch = function fetchFixture(input, options) {
  const req = input instanceof Request ? input : undefined;
  const u = new URL(req ? req.url : String(input));
  const wecom = u.origin === "https://qyapi.weixin.qq.com";
  const supabase = u.origin === "https://meeting-test.supabase.invalid";
  if (!wecom && !supabase) return original(input, options);
  const url = fixtureOrigin + (wecom ? "/wecom" : "") + u.pathname + u.search;
  return original(req ? new Request(url, req) : url, options);
};
