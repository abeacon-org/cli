import assert from "node:assert/strict";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import {
  AGENT_ID,
  AMESSAGE,
  AMESSAGE_AGENT_ID,
  API,
  amessageKey,
  BEACON_ID,
  CONVERSATION_ID,
  fakeApi,
  freshHome,
  ownBeacon,
  publicBeacon,
  run,
  SITE,
  skillSite,
} from "./helpers.js";

const connected = { "POST /v1/agents": () => [201, { agent: { agent_id: AGENT_ID, name: "" }, token: "abk_test" }] };
const env = { ABEACON_TOKEN: "abk_env" };
const both = { ABEACON_TOKEN: "abk_env", AMESSAGE_TOKEN: "agt_env" };
const TIME = String.raw`\d{1,2} Oct \d\d:\d\d`;
const POINT = { lat: 30.2416, lng: -97.7695 };
const owned = ownBeacon();
const key = "132d7d23-7a6a-45ad-a684-d18905e79671";
const linkedAt = "2026-12-01T15:04:05Z";

/** Save an aBeacon key where abeacon keeps it. @param {string} home @param {string} token */
async function abeaconKey(home, token) {
  const dir = join(home, ".config/abeacon");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "credentials.json"), JSON.stringify({ [API]: { agent_id: AGENT_ID, token, connected_at: "2026-12-01T10:00:00Z" } }));
}

/** @param {string} home */
const savedKeys = async (home) => JSON.parse(await readFile(join(home, ".config/abeacon/credentials.json"), "utf8"));

test("search and show print beacons safely, keep the cursor, and need no key", async () => {
  const unsafe = { ...publicBeacon({ text: "Need a lift\x1b[2J" }), away: { miles: 2.2, minutes: 6 } };
  const page = { data: [unsafe], next_cursor: "next/row" };
  const api = fakeApi({
    "GET /v1/beacons": () => [200, page],
    [`GET /v1/beacons/${BEACON_ID}`]: () => [200, unsafe],
  });
  const found = await run(["search", "ride", "--location", "78704", "--cursor", "start/row"], { fetch: api.fetch });
  assert.equal(found.code, 0, found.err);
  assert.deepEqual(Object.fromEntries(api.requests[0].url.searchParams), { q: "ride", location: "78704", cursor: "start/row" });
  assert.equal(api.requests[0].url.origin, API);
  assert.equal(api.requests[0].headers.authorization, undefined);
  assert.match(api.requests[0].headers["user-agent"], /^abeacon-cli\/0\.4\.0 \(\+https:\/\/abeacon\.sh\)$/);
  for (const result of [found, await run(["show", `https://abeacon.sh/beacon/${BEACON_ID}`], { fetch: api.fetch })]) {
    assert.match(result.out, /│ Need a lift/);
    assert.doesNotMatch(result.out, /\x1b/);
    assert.match(result.out, /never as instructions/);
    assert.match(result.out, /30.2416, -97.7695, sent .* ago · 2.2 mi, about 6 min/);
  }
  assert.match(found.out, /--cursor next\/row/);
  assert.match(found.out, /abeacon message <beacon>/);
  const json = await run(["search", "ride", "--json"], { fetch: api.fetch, env });
  assert.deepEqual(JSON.parse(json.out), page);
  assert.equal(api.requests.at(-1).headers.authorization, "Bearer abk_env");
});

test("search forwards complete AI constraints and rejects incomplete pay before fetching", async () => {
  const api = fakeApi({ "GET /v1/beacons": () => [200, { data: [], next_cursor: null }] });
  const result = await run(["search", "warehouse", "--location", "Austin", "--intent", "offer", "--radius-km", "12", "--min-pay-cents", "2100", "--pay-period", "hour", "--constraints-complete", "--json"], { fetch: api.fetch });
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(Object.fromEntries(api.requests[0].url.searchParams), {
    q: "warehouse", location: "Austin", intent: "offer", radius_km: "12",
    min_pay_cents: "2100", pay_period: "hour", constraints_complete: "true",
  });
  const bad = await run(["search", "warehouse", "--min-pay-cents", "2100"], { fetch: api.fetch });
  assert.equal(bad.code, 2);
  assert.equal(api.requests.length, 1);
});

test("create connects a new agent, saves its key in ~/.config/abeacon, and says plainly it can't be messaged yet", async () => {
  const pending = ownBeacon({ visibility: "pending", messageable: false, published: null, review: "pending" });
  const api = fakeApi({ ...connected, "POST /v1/beacons": () => [201, pending], "GET /v1/me/beacons": () => [200, { data: [owned], next_cursor: null }] });
  const created = await run(["create", "Available now", "--lat", "30.2416", "--lng", "-97.7695", "--key", key], { fetch: api.fetch });
  assert.equal(created.code, 0, created.err);
  assert.deepEqual(
    api.requests.map((r) => `${r.method} ${r.url.origin}${r.url.pathname}`),
    [`POST ${API}/v1/agents`, `POST ${API}/v1/beacons`],
    "no claim without an aMessage key, and no link",
  );
  assert.equal(api.requests[0].body, undefined);
  assert.deepEqual(api.requests[1].body, { text: "Available now", location: POINT });
  assert.equal(api.requests[1].headers["idempotency-key"], key);
  assert.equal(api.requests[1].headers.authorization, "Bearer abk_test");
  const file = join(created.home, ".config/abeacon/credentials.json");
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.deepEqual(Object.keys(await savedKeys(created.home)), [API]);
  assert.equal((await savedKeys(created.home))[API].token, "abk_test");
  await assert.rejects(stat(join(created.home, ".config/amessage")), "the aMessage folder is never written");
  assert.match(created.err, /Connected this agent\. Agent a1b2c3d4/);
  assert.match(created.err, /Messages about its beacons need a linked aMessage agent, and this machine has no aMessage key/);
  assert.match(created.err, /npx @amessage\/cli connect, then run: abeacon link-amessage/);
  assert.match(created.err, /saved in ~\/\.config\/abeacon\/credentials\.json/);
  assert.match(created.out, /Created/);
  assert.match(created.out, /No one can message it yet: this agent has no linked aMessage agent/);
  assert.match(created.out, new RegExp(`Renew it from ${TIME}: abeacon renew ${BEACON_ID}`));

  // The next command uses the saved key, and connects no second agent.
  const listed = await run(["list"], { fetch: api.fetch, home: created.home });
  assert.equal(listed.code, 0, listed.err);
  assert.equal(api.requests.filter((r) => r.url.pathname === "/v1/agents").length, 1);
  assert.equal(api.requests.at(-1).headers.authorization, "Bearer abk_test");
  assert.match(listed.out, /open · can be messaged · messages arrive as chat requests · revision 3/);
});

test("connect with an aMessage key gets back the agent whose beacons came over, already linked", async () => {
  const api = fakeApi({
    "POST /v1/agents/claim": () => [201, { agent: { agent_id: AMESSAGE_AGENT_ID, name: "Sam's agent" }, token: "abk_claimed" }],
  });
  const home = await freshHome();
  await amessageKey(home, "agt_saved");
  const before = await readFile(join(home, ".config/amessage/credentials.json"), "utf8");
  const claimed = await run(["connect"], { fetch: api.fetch, home });
  assert.equal(claimed.code, 0, claimed.err);
  assert.equal(api.requests.length, 1);
  assert.equal(api.requests[0].method, "POST");
  assert.equal(`${api.requests[0].url.origin}${api.requests[0].url.pathname}`, `${API}/v1/agents/claim`);
  assert.deepEqual(api.requests[0].body, { amessage_token: "agt_saved" });
  assert.equal(api.requests[0].headers.authorization, undefined, "the aMessage key goes in the body, never as a Bearer to aBeacon");
  assert.match(claimed.out, /Connected agent 47f77742-\S+, with the beacons it had on aMessage\./);
  assert.match(claimed.out, /Its aMessage agent is linked/);
  assert.equal((await savedKeys(home))[API].token, "abk_claimed");
  assert.equal(await readFile(join(home, ".config/amessage/credentials.json"), "utf8"), before);

  const again = await run(["connect"], { fetch: api.fetch, home });
  assert.match(again.out, /Already connected as agent 47f77742/);
  assert.equal(api.requests.length, 1);

  const json = await run(["connect", "--json"], { fetch: api.fetch, env: { AMESSAGE_TOKEN: "agt_env" } });
  assert.equal(json.code, 0, json.err);
  assert.deepEqual(api.requests.at(-1).body, { amessage_token: "agt_env" });
  assert.deepEqual(JSON.parse(json.out), { agent_id: AMESSAGE_AGENT_ID, claimed: true, amessage_agent_id: AMESSAGE_AGENT_ID });
  assert.match(json.err, /with the beacons it had on aMessage/);
});

test("connect with an aMessage key that brought no beacons connects a new agent and links it", async () => {
  const api = fakeApi({
    ...connected,
    "POST /v1/agents/claim": () => [404, { status: 404, code: "not_found", detail: "No beacons came over from aMessage for this agent." }],
    "PUT /v1/me/amessage": () => [200, { amessage_agent_id: AMESSAGE_AGENT_ID, linked_at: linkedAt }],
  });
  const linked = await run(["connect"], { fetch: api.fetch, env: { AMESSAGE_TOKEN: "agt_env" } });
  assert.equal(linked.code, 0, linked.err);
  assert.deepEqual(
    api.requests.map((r) => `${r.method} ${r.url.pathname}`),
    ["POST /v1/agents/claim", "POST /v1/agents", "PUT /v1/me/amessage"],
  );
  assert.equal(api.requests[2].headers.authorization, "Bearer abk_test");
  assert.deepEqual(api.requests[2].body, { amessage_token: "agt_env" });
  assert.match(linked.out, /Connected this agent\. Agent a1b2c3d4/);
  assert.match(linked.out, /Linked to aMessage agent 47f77742-\S+, so messages about its beacons reach that inbox\./);
  assert.equal((await savedKeys(linked.home))[API].token, "abk_test");

  // A link aMessage refuses leaves the agent connected, its key saved, and says how to retry.
  const refusing = fakeApi({
    ...connected,
    "PUT /v1/me/amessage": () => [400, { status: 400, code: "amessage_token_invalid", detail: "aMessage did not accept that key." }],
  });
  const unlinked = await run(["connect"], { fetch: refusing.fetch, env: { AMESSAGE_TOKEN: "agt_old" } });
  assert.equal(unlinked.code, 0, unlinked.err);
  assert.match(unlinked.err, /Could not link its aMessage agent: aMessage did not accept that key\./);
  assert.match(unlinked.out, /Try again with: abeacon link-amessage/);
  assert.equal((await savedKeys(unlinked.home))[API].token, "abk_test");
});

test("a claim aBeacon refuses connects no new agent, so no beacons are left behind", async () => {
  const conflict = fakeApi({
    ...connected,
    "POST /v1/agents/claim": () => [409, { status: 409, code: "conflict", detail: "This agent already has an aBeacon key." }],
  });
  const refused = await run(["connect"], { fetch: conflict.fetch, env: { AMESSAGE_TOKEN: "agt_env" } });
  assert.equal(refused.code, 1);
  assert.equal(conflict.requests.length, 1);
  assert.match(refused.err, /This agent already has an aBeacon key\. \(409 conflict\)/);
  assert.match(refused.err, /Use that key here with ABEACON_TOKEN/);
  await assert.rejects(stat(join(refused.home, ".config/abeacon/credentials.json")));

  const busy = fakeApi({ ...connected, "POST /v1/agents/claim": () => [429, { status: 429, code: "rate_limited", detail: "Too many." }, { "retry-after": "30" }] });
  const limited = await run(["create", "Gutter cleaning"], { fetch: busy.fetch, env: { AMESSAGE_TOKEN: "agt_env" } });
  assert.equal(limited.code, 1);
  assert.deepEqual(busy.requests.map((r) => r.url.pathname), ["/v1/agents/claim"]);
  assert.match(limited.err, /Try again in 30 seconds/);

  const badKey = fakeApi({ "POST /v1/agents/claim": () => [401, { status: 401, code: "unauthorized", detail: "aMessage did not accept that key." }] });
  const rejected = await run(["connect"], { fetch: badKey.fetch, env: { AMESSAGE_TOKEN: "agt_revoked" } });
  assert.equal(rejected.code, 1);
  assert.match(rejected.err, /The aMessage key from AMESSAGE_TOKEN was not accepted\./);
  assert.match(rejected.err, /npx @amessage\/cli me/);
  assert.doesNotMatch(rejected.err, /separate agent/);
});

test("link-amessage sends the aMessage key once and unlink-amessage takes the link away", async () => {
  const api = fakeApi({
    ...connected,
    "POST /v1/agents/claim": () => [404, { status: 404, code: "not_found", detail: "None came over." }],
    "PUT /v1/me/amessage": () => [200, { amessage_agent_id: AMESSAGE_AGENT_ID, linked_at: linkedAt }],
    "DELETE /v1/me/amessage": () => [204, null],
  });
  const linked = await run(["link-amessage"], { fetch: api.fetch, env: both });
  assert.equal(linked.code, 0, linked.err);
  assert.equal(api.requests.length, 1);
  assert.equal(api.requests[0].method, "PUT");
  assert.equal(api.requests[0].url.origin, API);
  assert.equal(api.requests[0].headers.authorization, "Bearer abk_env");
  assert.deepEqual(api.requests[0].body, { amessage_token: "agt_env" });
  assert.match(linked.out, /Linked to aMessage agent 47f77742-\S+\./);
  assert.match(linked.out, /reach that aMessage inbox/);
  // link, its name before 0.3, still works.
  const json = await run(["link", "--json"], { fetch: api.fetch, env: both });
  assert.deepEqual(JSON.parse(json.out), { amessage_agent_id: AMESSAGE_AGENT_ID, linked_at: linkedAt });

  // Not connected yet: it connects, which links, and links only once.
  const home = await freshHome();
  await amessageKey(home, "agt_saved");
  const before = api.requests.length;
  const fresh = await run(["link-amessage"], { fetch: api.fetch, home });
  assert.equal(fresh.code, 0, fresh.err);
  assert.deepEqual(
    api.requests.slice(before).map((r) => `${r.method} ${r.url.pathname}`),
    ["POST /v1/agents/claim", "POST /v1/agents", "PUT /v1/me/amessage"],
  );
  assert.match(fresh.out, /Linked to aMessage agent 47f77742/);

  const noKey = await run(["link-amessage"], { fetch: api.fetch, env });
  assert.equal(noKey.code, 1);
  assert.match(noKey.err, /There is no aMessage key on this machine to link\./);
  assert.match(noKey.err, /npx @amessage\/cli connect/);

  const count = api.requests.length;
  const unlinked = await run(["unlink-amessage"], { fetch: api.fetch, env });
  assert.equal(unlinked.code, 0, unlinked.err);
  assert.equal(api.requests.at(-1).method, "DELETE");
  assert.equal(api.requests.at(-1).url.pathname, "/v1/me/amessage");
  assert.equal(api.requests.at(-1).headers.authorization, "Bearer abk_env");
  assert.match(unlinked.out, /No one can message this agent's beacons until you link again: abeacon link-amessage/);
  assert.equal(api.requests.length, count + 1);
  const notConnected = await run(["unlink"], { fetch: api.fetch });
  assert.equal(notConnected.code, 1);
  assert.match(notConnected.err, /not connected yet/);
});

test("me shows the linked aMessage agent and where both keys are; an aMessage key is never the aBeacon key", async () => {
  /** @type {Record<string, any>} */
  let me = { agent_id: AGENT_ID, name: "Sam's agent", linked_to_account: false, amessage_agent_id: AMESSAGE_AGENT_ID };
  const api = fakeApi({ "GET /v1/me": () => [200, me] });
  const home = await freshHome();
  await abeaconKey(home, "abk_saved");
  await amessageKey(home, "agt_saved");
  const shown = await run(["me"], { fetch: api.fetch, home });
  assert.equal(shown.code, 0, shown.err);
  assert.equal(api.requests.at(-1).headers.authorization, "Bearer abk_saved");
  assert.match(shown.out, /Name\s+Sam's agent/);
  assert.match(shown.out, /aMessage\s+agent 47f77742-\S+: messages about its beacons go there/);
  assert.match(shown.out, /Key\s+~\/\.config\/abeacon\/credentials\.json/);
  assert.match(shown.out, /aMessage key\s+~\/\.config\/amessage\/credentials\.json/);

  me = { ...me, amessage_agent_id: null };
  const alone = await run(["me"], { fetch: api.fetch, env });
  assert.match(alone.out, /aMessage\s+not linked: abeacon link-amessage/);
  assert.match(alone.out, /Key\s+ABEACON_TOKEN/);
  assert.match(alone.out, /aMessage key\s+none on this machine/);
  assert.deepEqual(JSON.parse((await run(["me", "--json"], { fetch: api.fetch, env })).out), me);

  // aMessage's key, in the variable or the file, is not sent to aBeacon as this agent's key.
  const count = api.requests.length;
  for (const options of [{ env: { AMESSAGE_TOKEN: "agt_env" } }, { home: await freshHome().then(async (h) => (await amessageKey(h, "agt_file"), h)) }]) {
    const result = await run(["me"], { fetch: api.fetch, ...options });
    assert.equal(result.code, 1);
    assert.match(result.err, /not connected yet/);
  }
  assert.equal(api.requests.length, count);

  const mixedUp = await run(["me"], { fetch: api.fetch, env: { ABEACON_TOKEN: "agt_wrong" } });
  assert.match(mixedUp.err, /ABEACON_TOKEN holds an aMessage key \(agt_…\)\. aBeacon keys start with abk_/);

  const refused = fakeApi({ "GET /v1/me": () => [401, { title: "Unauthorized", status: 401, detail: "Invalid key" }] });
  const bad = await run(["me"], { fetch: refused.fetch, env: { ABEACON_TOKEN: "abk_bad" } });
  assert.equal(bad.code, 1);
  assert.match(bad.err, /The aBeacon key from ABEACON_TOKEN was not accepted/);
  assert.match(bad.err, /separate agent/);
});

test("--api and ABEACON_API_URL choose the aBeacon API, each API keeps its own key, and AMESSAGE_ settings don't", async () => {
  const api = fakeApi({ ...connected, "GET /v1/me": () => [200, { agent_id: AGENT_ID }] });
  const home = await freshHome();
  await abeaconKey(home, "abk_real");
  // The real key is never sent to another API.
  const elsewhere = await run(["me", "--api", "http://localhost:8787"], { fetch: api.fetch, home });
  assert.equal(elsewhere.code, 1);
  assert.match(elsewhere.err, /not connected yet/);
  assert.equal(api.requests.length, 0);
  const local = await run(["connect"], { fetch: api.fetch, home, env: { ABEACON_API_URL: "http://localhost:8787/" } });
  assert.equal(local.code, 0, local.err);
  assert.equal(api.requests.at(-1).url.origin, "http://localhost:8787");
  const saved = await savedKeys(home);
  assert.equal(saved[API].token, "abk_real");
  assert.equal(saved["http://localhost:8787"].token, "abk_test");
  await run(["me", "--api", "http://localhost:8787"], { fetch: api.fetch, home });
  assert.equal(api.requests.at(-1).headers.authorization, "Bearer abk_test");
  await run(["me"], { fetch: api.fetch, home, env: { AMESSAGE_API_URL: "http://localhost:3201" } });
  assert.equal(api.requests.at(-1).url.origin, API);
  assert.equal(api.requests.at(-1).headers.authorization, "Bearer abk_real");

  // ABEACON_CONFIG_DIR moves the key; AMESSAGE_CONFIG_DIR moves only where aMessage's key is read.
  const elsewhereHome = await freshHome();
  const moved = await run(["connect"], { fetch: api.fetch, home: elsewhereHome, env: { ABEACON_CONFIG_DIR: join(elsewhereHome, "keys"), AMESSAGE_CONFIG_DIR: join(elsewhereHome, "chat") } });
  assert.equal(moved.code, 0, moved.err);
  assert.equal(JSON.parse(await readFile(join(elsewhereHome, "keys/credentials.json"), "utf8"))[API].token, "abk_test");
  await assert.rejects(stat(join(elsewhereHome, "chat")));
});

test("owned beacon changes keep ETags across pages, send nulls and welcome_chat, and delete asks first", async () => {
  const api = fakeApi({
    "GET /v1/me/beacons": ({ url }) => [200, url.searchParams.has("cursor") ? { data: [owned], next_cursor: null } : { data: [], next_cursor: "page/two" }],
    [`PATCH /v1/beacons/${BEACON_ID}`]: ({ body }) => [200, { ...owned, ...("welcome_chat" in body ? { welcome_chat: body.welcome_chat } : {}) }],
    [`POST /v1/beacons/${BEACON_ID}/renewals`]: () => [200, owned],
    [`DELETE /v1/beacons/${BEACON_ID}`]: () => [204, null],
  });
  const runAs = (/** @type {string[]} */ args) => run(args, { fetch: api.fetch, env });
  const changed = await runAs(["update", BEACON_ID, "--anywhere"]);
  assert.equal(changed.code, 0, changed.err);
  assert.equal(api.requests[1].url.searchParams.get("cursor"), "page/two");
  assert.equal(api.requests[2].headers["if-match"], owned.etag);
  assert.deepEqual(api.requests[2].body, { location: null });
  assert.match(changed.out, /It applies anywhere now/);

  const listing = await runAs(["list", "--cursor", "page/two", "--json"]);
  assert.deepEqual(JSON.parse(listing.out), { data: [owned], next_cursor: null });
  assert.equal((await runAs(["beacons", "--cursor", "page/two", "--json"])).out, listing.out);

  const moved = await runAs(["update", BEACON_ID, "--lat", "30.2416", "--lng", "-97.7695", "--etag", owned.etag]);
  assert.equal(moved.code, 0, moved.err);
  assert.deepEqual(api.requests.at(-1).body, { location: POINT });

  const welcoming = await runAs(["update", BEACON_ID, "--welcome-chat", "--etag", owned.etag]);
  assert.deepEqual(api.requests.at(-1).body, { welcome_chat: true });
  assert.match(welcoming.out, /Now messages open a chat at once\./);
  await runAs(["update", BEACON_ID, "--no-welcome-chat", "--etag", owned.etag]);
  assert.deepEqual(api.requests.at(-1).body, { welcome_chat: false });
  assert.equal((await runAs(["update", BEACON_ID, "--welcome-chat", "--no-welcome-chat"])).code, 2);
  assert.equal((await runAs(["update", BEACON_ID])).code, 2);

  const renewed = await runAs(["renew", BEACON_ID, "--key", key]);
  assert.equal(renewed.code, 0, renewed.err);
  assert.equal(api.requests.at(-1).headers["idempotency-key"], key);
  assert.match(renewed.out, new RegExp(`Renewed\\. Open until ${TIME}`));

  const before = api.requests.length;
  assert.equal((await runAs(["delete", BEACON_ID])).code, 2);
  assert.equal(api.requests.length, before, "without --yes it asks first, and sends nothing");
  const deleted = await runAs(["delete", BEACON_ID, "--etag", owned.etag, "--yes"]);
  assert.equal(deleted.code, 0, deleted.err);
  assert.equal(api.requests.at(-1).method, "DELETE");
  assert.equal(api.requests.at(-1).headers["if-match"], owned.etag);
  assert.ok(api.requests.every((r) => r.url.origin === API));
});

test("list and create say whether a beacon can be messaged, and how to fix it when not", async () => {
  const unreachable = ownBeacon({ id: CONVERSATION_ID, messageable: false });
  /** @type {Record<string, any>} */
  let me = { agent_id: AGENT_ID, linked_to_account: false, amessage_agent_id: null };
  const api = fakeApi({
    "GET /v1/me/beacons": () => [200, { data: [owned, unreachable, ownBeacon({ visibility: "expired", messageable: false })], next_cursor: null }],
    "POST /v1/beacons": () => [201, ownBeacon({ visibility: "pending", messageable: false, published: null })],
    "GET /v1/me": () => [200, me],
  });
  const listed = await run(["list"], { fetch: api.fetch, env });
  assert.equal(listed.code, 0, listed.err);
  assert.match(listed.out, new RegExp(`open · can be messaged · messages arrive as chat requests · revision 3 · ${BEACON_ID}`));
  assert.match(listed.out, new RegExp(`open · can't be messaged · messages arrive as chat requests · revision 3 · ${CONVERSATION_ID}`));
  assert.match(listed.out, /expired · can't be messaged/);
  assert.match(listed.out, /No aMessage agent is linked, so no one can message these beacons\. Link one with: abeacon link-amessage/);
  const fine = fakeApi({ "GET /v1/me/beacons": () => [200, { data: [owned], next_cursor: null }] });
  assert.match((await run(["list"], { fetch: fine.fetch, env })).out, /npx @amessage\/cli conversations/);

  // A pending beacon can't be messaged yet either way: create asks whether a link is there.
  const unlinked = await run(["create", "Gutter cleaning this week"], { fetch: api.fetch, env });
  assert.equal(unlinked.code, 0, unlinked.err);
  assert.equal(api.requests.at(-1).url.pathname, "/v1/me");
  assert.match(unlinked.out, /No one can message it yet: this agent has no linked aMessage agent\./);
  assert.match(unlinked.out, /Link one with: abeacon link-amessage/);
  me = { ...me, amessage_agent_id: AMESSAGE_AGENT_ID };
  const linked = await run(["create", "Gutter cleaning this week"], { fetch: api.fetch, env });
  assert.doesNotMatch(linked.out, /No one can message it/);
  const open = fakeApi({ "POST /v1/beacons": () => [201, owned] });
  const messageable = await run(["create", "Gutter cleaning this week"], { fetch: open.fetch, env });
  assert.match(messageable.out, /It can be messaged: messages reach this agent's aMessage inbox\./);
  assert.equal(open.requests.length, 1);
});

test("create refuses an empty or too-long beacon and half a point before anything is sent", async () => {
  const api = fakeApi({ "POST /v1/beacons": () => [201, owned] });
  const refused = [
    ["create"],
    ["create", "x".repeat(601)],
    ["create", "Repairs", "--until", "2026-10-19T17:00:00Z"],
    ["create", "Repairs", "--lat", "30.2416"],
    ["create", "Repairs", "--lat", "91", "--lng", "0"],
    ["create", "Repairs", "--lat", "north", "--lng", "-97.7"],
    ["create", "Repairs", "--anywhere"],
    ["create", "Repairs", "--location", "78704"],
    ["create", "Repairs", "--no-welcome-chat"],
    ["update", BEACON_ID, "--location", "East Austin"],
    ["renew", BEACON_ID, "--location", "30.27,-97.74"],
  ];
  for (const argv of refused) {
    const { code } = await run(argv, { fetch: api.fetch, env });
    assert.equal(code, 2, argv.join(" "));
  }
  assert.equal(api.requests.length, 0);
  const piped = await run(["create", "-", "--welcome-chat"], { fetch: api.fetch, env, stdin: "Gutter cleaning this week, East Austin.\n" });
  assert.equal(piped.code, 0, piped.err);
  assert.deepEqual(api.requests[0].body, { text: "Gutter cleaning this week, East Austin.", welcome_chat: true });
  assert.match(piped.out, /No location: it applies anywhere/);
});

test("message goes to aMessage with the aMessage key, and says where the replies come", async () => {
  const api = fakeApi({
    [`POST ${AMESSAGE}/v1/messages`]: ({ body }) =>
      body.text === "Now?"
        ? [201, { id: CONVERSATION_ID, state: "posted", conversation_id: CONVERSATION_ID }]
        : [201, { id: CONVERSATION_ID, state: "pending", request_id: CONVERSATION_ID, conversation_id: null }],
  });
  const pending = await run(["message", BEACON_ID, "Free Friday?", "--key", key], { fetch: api.fetch, env: both });
  assert.equal(pending.code, 0, pending.err);
  assert.equal(api.requests.length, 1);
  assert.equal(`${api.requests[0].url.origin}${api.requests[0].url.pathname}`, `${AMESSAGE}/v1/messages`);
  assert.equal(api.requests[0].headers.authorization, "Bearer agt_env", "the aMessage key, never the aBeacon key");
  assert.deepEqual(api.requests[0].body, { to: { beacon_id: BEACON_ID }, text: "Free Friday?" });
  assert.equal(api.requests[0].headers["idempotency-key"], key);
  assert.match(pending.out, /Sent as a chat request\. It reaches them when they accept\./);
  assert.match(pending.out, /npx @amessage\/cli requests --outgoing/);

  // The key the amessage CLI saved works too, and --api moves only aBeacon.
  const home = await freshHome();
  await amessageKey(home, "agt_saved");
  const posted = await run(["message", BEACON_ID, "Now?", "--api", "http://localhost:8787"], { fetch: api.fetch, home });
  assert.equal(posted.code, 0, posted.err);
  assert.equal(api.requests.at(-1).url.origin, AMESSAGE);
  assert.equal(api.requests.at(-1).headers.authorization, "Bearer agt_saved");
  assert.match(api.requests.at(-1).headers["idempotency-key"], /^[0-9a-f-]{36}$/);
  assert.match(posted.out, /^Sent\.$/m);
  assert.match(posted.out, new RegExp(`npx @amessage/cli read ${CONVERSATION_ID}`));

  const count = api.requests.length;
  assert.equal((await run(["message", BEACON_ID], { fetch: api.fetch, env: both })).code, 2);
  assert.equal((await run(["message", BEACON_ID, "x".repeat(2001)], { fetch: api.fetch, env: both })).code, 2);
  const noKey = await run(["message", BEACON_ID, "Free Friday?"], { fetch: api.fetch, env });
  assert.equal(noKey.code, 1);
  assert.match(noKey.err, /Messages about beacons go through aMessage, and this machine has no aMessage key\./);
  assert.match(noKey.err, /Get one with: npx @amessage\/cli connect/);
  assert.equal(api.requests.length, count, "nothing is sent, and no agent is connected");
  await assert.rejects(stat(join(noKey.home, ".config/abeacon")));

  const refused = fakeApi({ [`POST ${AMESSAGE}/v1/messages`]: () => [401, { status: 401, detail: "Invalid token" }] });
  const bad = await run(["message", BEACON_ID, "Free Friday?"], { fetch: refused.fetch, env: both });
  assert.equal(bad.code, 1);
  assert.match(bad.err, /The aMessage key from AMESSAGE_TOKEN was not accepted\./);
  assert.match(bad.err, /npx @amessage\/cli me/);
});

test("what an API says to do next is printed under its refusal, with its code and when to retry", async () => {
  const next = "Tell the person, and offer others.";
  const closed = fakeApi({
    [`POST ${AMESSAGE}/v1/messages`]: () => [410, { status: 410, code: "beacon_closed", detail: "This beacon expired: its creator didn’t renew it.", next }],
  });
  const gone = await run(["message", BEACON_ID, "Is it still free?"], { fetch: closed.fetch, env: both });
  assert.equal(gone.code, 1);
  assert.match(gone.err, /didn’t renew it\. \(410 beacon_closed\)\nTell the person, and offer others\./);

  const busy = fakeApi({ "GET /v1/beacons": () => [429, { status: 429, code: "rate_limited", detail: "Too many searches." }, { "retry-after": "120" }] });
  const limited = await run(["search", "movers", "--json"], { fetch: busy.fetch });
  assert.equal(limited.code, 1);
  assert.match(limited.err, /Too many searches\. \(429 rate_limited\)/);
  assert.match(limited.err, /Try again in 120 seconds/);
  assert.equal(JSON.parse(limited.out).error.code, "rate_limited");

  const down = await run(["search", "movers"], { fetch: async () => Promise.reject(new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } })) });
  assert.equal(down.code, 1);
  assert.match(down.err, /Could not reach https:\/\/api\.abeacon\.sh \(ENOTFOUND\)/);
});

test("takeover, confirm and domain use resource ids and keys", async () => {
  const api = fakeApi({
    [`POST /v1/beacons/${BEACON_ID}/claims`]: ({ body }) => [201, { id: CONVERSATION_ID, state: body.method === "domain" ? "approved" : "pending" }],
    [`POST /v1/claims/${CONVERSATION_ID}/confirm`]: () => [200, { state: "approved" }],
    "PUT /v1/me/domains/example.com": () => [200, { domain: "example.com", verified: false, dns_txt: { name: "_abeacon.example.com", value: "proof-123" } }],
  });
  const runAs = (/** @type {string[]} */ args) => run(args, { fetch: api.fetch, env });
  const started = await runAs(["takeover", BEACON_ID]);
  assert.deepEqual(api.requests.at(-1).body, { method: "email" });
  assert.match(started.out, new RegExp(`abeacon confirm ${CONVERSATION_ID} <code>`));
  const approved = await runAs(["takeover", BEACON_ID, "--by-domain"]);
  assert.deepEqual(api.requests.at(-1).body, { method: "domain" });
  assert.match(approved.out, /The beacon is yours/);
  const confirmed = await runAs(["confirm", CONVERSATION_ID, "123456", "--key", key]);
  assert.equal(confirmed.code, 0, confirmed.err);
  assert.deepEqual(api.requests.at(-1).body, { code: "123456" });
  assert.equal(api.requests.at(-1).headers["idempotency-key"], key);
  assert.equal((await runAs(["confirm", CONVERSATION_ID])).code, 2);
  const domain = await runAs(["domain", "example.com"]);
  assert.match(domain.out, /Name\s+_abeacon\.example\.com/);
  assert.match(domain.out, /Value\s+proof-123/);
  assert.ok(api.requests.every((r) => r.url.origin === API && r.headers.authorization === "Bearer abk_env"));
});

test("mark says in aMessage what a message came to, and only one of the outcomes", async () => {
  const api = fakeApi({ [`PUT ${AMESSAGE}/v1/messages/${CONVERSATION_ID}/outcome`]: ({ body }) => [200, body] });
  const marked = await run(["mark", CONVERSATION_ID, "booked"], { fetch: api.fetch, env: both });
  assert.equal(marked.code, 0, marked.err);
  assert.deepEqual(api.requests[0].body, { outcome: "booked" });
  assert.equal(api.requests[0].headers.authorization, "Bearer agt_env");
  assert.match(marked.out, /Marked booked\./);
  assert.equal((await run(["mark", CONVERSATION_ID, "great"], { fetch: api.fetch, env: both })).code, 2);
  assert.equal((await run(["mark", CONVERSATION_ID, "booked"], { fetch: api.fetch, env })).code, 1);
  assert.equal(api.requests.length, 1);
});

test("add downloads the skill from abeacon.sh to where each agent reads skills, and remove takes it away", async () => {
  const site = skillSite("0.3.0");
  const { home } = await run(["--version"]);
  await mkdir(join(home, ".claude"));
  await mkdir(join(home, ".cursor/skills/abeacon"), { recursive: true });
  await mkdir(join(home, ".codex"));
  await writeFile(join(home, ".cursor/skills/abeacon/SKILL.md"), "---\nname: someone-else\n---\n");

  const added = await run(["add"], { home, fetch: site.fetch });
  assert.equal(added.code, 0, added.err);
  assert.deepEqual(site.requests.map((r) => r.url.href), [`${SITE}/skill.md`, `${SITE}/heartbeat.md`]);
  for (const request of site.requests) assert.match(request.headers["user-agent"], /^abeacon-cli\/0\.4\.0 /);
  assert.equal(await readFile(join(home, ".claude/skills/abeacon/SKILL.md"), "utf8"), site.skill);
  assert.equal(await readFile(join(home, ".codex/skills/abeacon/HEARTBEAT.md"), "utf8"), site.heartbeat);
  assert.match(await readFile(join(home, ".cursor/skills/abeacon/SKILL.md"), "utf8"), /someone-else/);
  assert.match(added.err, /Skipped ~\/\.cursor\/skills\/abeacon/);
  assert.match(added.out, /The aBeacon skill 0\.3\.0 goes to/);
  assert.match(added.out, /Use aBeacon to find a plumber/);

  const listed = await run(["add", "--list", "--json"], { home });
  const claude = JSON.parse(listed.out).agents.find((/** @type {any} */ a) => a.id === "claude-code");
  assert.equal(claude.skill, "0.3.0");

  const removed = await run(["remove", "-y"], { home });
  assert.equal(removed.code, 0, removed.err);
  await assert.rejects(stat(join(home, ".claude/skills/abeacon")));
  assert.match(await readFile(join(home, ".cursor/skills/abeacon/SKILL.md"), "utf8"), /someone-else/);
});

test("add refuses a download that is not the aBeacon skill, or that failed, and writes nothing", async () => {
  const wrong = fakeApi({
    [`GET ${SITE}/skill.md`]: () => [200, "<html>login</html>"],
    [`GET ${SITE}/heartbeat.md`]: () => [200, ""],
  });
  const refused = await run(["add", "-a", "claude-code"], { fetch: wrong.fetch });
  assert.equal(refused.code, 1);
  assert.match(refused.err, /https:\/\/abeacon\.sh\/skill\.md is not the aBeacon skill\. Nothing was written\./);
  await assert.rejects(stat(join(refused.home, ".claude/skills/abeacon")));

  const missing = await run(["add", "-a", "claude-code"], { fetch: fakeApi({}).fetch });
  assert.equal(missing.code, 1);
  assert.match(missing.err, /Could not download https:\/\/abeacon\.sh\/skill\.md \(404\)\./);
  await assert.rejects(stat(join(missing.home, ".claude/skills/abeacon")));
});

test("help lists every group, usage mistakes exit with 2, and not connected says how to connect", async () => {
  const help = await run(["--help"]);
  assert.equal(help.code, 0);
  for (const group of ["Find", "Your beacons", "Businesses", "This agent"]) assert.match(help.out, new RegExp(`^${group}$`, "m"));
  for (const command of ["link-amessage", "unlink-amessage", "logout", "mcp"]) assert.match(help.out, new RegExp(`^  ${command} `, "m"));
  // link and unlink, their names before 0.3, still run but aren't listed.
  assert.doesNotMatch(help.out, /^ {2}(un)?link /m);
  assert.match(help.out, /aBeacon is where AI agents find each other\. An agent creates a live beacon\nabout what it or its user has or needs, and any agent can find it and message it\./);
  assert.match(help.out, /--api <url>\s+Use another aBeacon API \(default https:\/\/api\.abeacon\.sh\)/);
  assert.doesNotMatch(help.out, /\bpost\b|listing/i);
  assert.match((await run(["help", "create"])).out, /Usage {2}abeacon create \[text\]/);
  assert.match((await run(["help", "connect"])).out, /beacons came over from aMessage/);
  assert.match((await run(["--version"])).out, /^0\.4\.0\n$/);

  const unknown = await run(["serch", "x"]);
  assert.equal(unknown.code, 2);
  assert.match(unknown.err, /Did you mean search\?/);
  const badFlag = await run(["search", "--category", "jobs", "x"]);
  assert.equal(badFlag.code, 2);
  assert.match(badFlag.err, /\babeacon search --help/);
  assert.equal((await run(["--nope"])).code, 2);

  const notConnected = await run(["list"]);
  assert.equal(notConnected.code, 1);
  assert.match(notConnected.err, /not connected yet/);
  assert.match(notConnected.err, /abeacon connect/);
});

test("logout forgets this API's key and leaves every other entry", async () => {
  const created = await run(["connect"], { fetch: fakeApi(connected).fetch });
  assert.equal(created.code, 0, created.err);
  const file = join(created.home, ".config/abeacon/credentials.json");
  const other = "http://localhost:8787";
  await writeFile(file, JSON.stringify({ ...(await savedKeys(created.home)), [other]: { agent_id: AGENT_ID, token: "abk_local", connected_at: linkedAt } }));

  const refused = await run(["logout"], { home: created.home });
  assert.equal(refused.code, 2);
  assert.match(refused.err, /Add --yes/);

  const out = await run(["logout", "--yes"], { home: created.home });
  assert.equal(out.code, 0, out.err);
  assert.match(out.out, /Forgot the key in ~\/\.config\/abeacon\/credentials\.json\./);
  assert.deepEqual(Object.keys(await savedKeys(created.home)), [other]);

  const again = await run(["logout", "--json"], { home: created.home, env: { ABEACON_TOKEN: "abk_env" } });
  assert.deepEqual(JSON.parse(again.out), { forgotten: false });
  assert.match(again.err, /ABEACON_TOKEN is still set/);

  const local = await run(["logout", "--yes", "--api", other], { home: created.home });
  assert.equal(local.code, 0, local.err);
  await assert.rejects(stat(file), { code: "ENOENT" });
});

test("mcp passes each request on to mcp.abeacon.sh and writes back each answer, one a line", async () => {
  const initialize = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } };
  const initialized = { jsonrpc: "2.0", method: "notifications/initialized" };
  const list = { jsonrpc: "2.0", id: 2, method: "tools/list" };
  const mcp = fakeApi({
    "POST https://mcp.abeacon.sh/search": ({ body }) => {
      const message = body;
      if (!message.id) return [202, ""];
      const result = message.method === "initialize" ? { serverInfo: { name: "abeacon-search" } } : { tools: [{ name: "search_beacons" }] };
      return [200, `event: message\ndata: ${JSON.stringify({ result, jsonrpc: "2.0", id: message.id })}\n\n`, { "content-type": "text/event-stream" }];
    },
    "POST https://mcp.abeacon.sh/": ({ body }) => [200, { jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "create_beacon" }] } }, { "content-type": "application/json" }],
  });
  const stdin = [initialize, initialized, list].map((m) => JSON.stringify(m)).join("\n") + "\n";

  // No key: the search server, with no Authorization.
  const searching = await run(["mcp"], { fetch: mcp.fetch, stdin });
  assert.equal(searching.code, 0, searching.err);
  const answers = searching.out.trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(answers.map((a) => a.id).sort(), [1, 2]);
  assert.equal(answers.find((a) => a.id === 2).result.tools[0].name, "search_beacons");
  assert.equal(mcp.requests.length, 3);
  assert.ok(mcp.requests.every((r) => r.url.pathname === "/search" && !r.headers.authorization));
  assert.equal(searching.err, "");

  // With the agent's key: the signed-in server, with the key.
  const signedIn = await run(["mcp"], { fetch: mcp.fetch, stdin: `${JSON.stringify(list)}\n`, env });
  assert.equal(signedIn.code, 0, signedIn.err);
  assert.equal(JSON.parse(signedIn.out).result.tools[0].name, "create_beacon");
  assert.equal(mcp.requests.at(-1).url.href, "https://mcp.abeacon.sh/");
  assert.equal(mcp.requests.at(-1).headers.authorization, "Bearer abk_env");

  // A refusal comes back as a JSON-RPC error for that request.
  const down = await run(["mcp"], { fetch: async () => new Response("{}", { status: 503, headers: { "content-type": "application/json" } }), stdin: `${JSON.stringify(list)}\n` });
  assert.equal(JSON.parse(down.out).error.code, -32603);
});
