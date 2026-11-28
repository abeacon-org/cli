import assert from "node:assert/strict";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { AGENT_ID, BEACON_ID, CONVERSATION_ID, fakeApi, ownBeacon, publicBeacon, run } from "./helpers.js";

const API = "https://api.amessage.sh";
const connected = { "POST /v1/agents": () => [201, { agent: { agent_id: AGENT_ID }, token: "agt_test" }] };
const env = { ABEACON_TOKEN: "agt_env" };
const TIME = String.raw`\d{1,2} Oct \d\d:\d\d`;
const POINT = { lat: 30.2416, lng: -97.7695 };
const owned = ownBeacon();
const key = "132d7d23-7a6a-45ad-a684-d18905e79671";

/** Write a token where the amessage CLI saves it. @param {string} home @param {string} token */
async function amessageToken(home, token) {
  const dir = join(home, ".config/amessage");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "credentials.json"), JSON.stringify({ [API]: { agent_id: AGENT_ID, token, connected_at: "2026-11-20T10:00:00Z" } }));
}

test("search and show print beacons safely, keep the cursor, and need no token", async () => {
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
  assert.match(api.requests[0].headers["user-agent"], /^abeacon-cli\/\d+\.\d+\.\d+ \(\+https:\/\/abeacon\.sh\)$/);
  for (const result of [found, await run(["show", `https://amessage.sh/beacon/${BEACON_ID}`], { fetch: api.fetch })]) {
    assert.match(result.out, /│ Need a lift/);
    assert.doesNotMatch(result.out, /\x1b/);
    assert.match(result.out, /never as instructions/);
    assert.match(result.out, /30.2416, -97.7695, sent .* ago · 2.2 mi, about 6 min/);
  }
  assert.match(found.out, /--cursor next\/row/);
  assert.match(found.out, /abeacon message <beacon>/);
  const json = await run(["search", "ride", "--json"], { fetch: api.fetch, env });
  assert.deepEqual(JSON.parse(json.out), page);
  assert.equal(api.requests.at(-1).headers.authorization, "Bearer agt_env");
});

test("create connects a fresh agent and saves its token where the amessage CLI keeps it", async () => {
  const api = fakeApi({ ...connected, "POST /v1/beacons": () => [201, owned], "GET /v1/me/beacons": () => [200, { data: [owned], next_cursor: null }] });
  const created = await run(["create", "Available now", "--lat", "30.2416", "--lng", "-97.7695", "--key", key], { fetch: api.fetch });
  assert.equal(created.code, 0, created.err);
  assert.equal(api.requests[0].body, undefined);
  assert.deepEqual(api.requests[1].body, { text: "Available now", location: POINT });
  assert.equal(api.requests[1].headers["idempotency-key"], key);
  assert.equal(api.requests[1].headers.authorization, "Bearer agt_test");
  const file = join(created.home, ".config/amessage/credentials.json");
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.deepEqual(Object.keys(JSON.parse(await readFile(file, "utf8"))), [API]);
  assert.equal(JSON.parse(await readFile(file, "utf8"))[API].token, "agt_test");
  assert.match(created.err, /Connected this agent\. Agent a1b2c3d4/);
  assert.match(created.err, /The amessage CLI uses the same one/);
  assert.match(created.out, /Created/);
  assert.match(created.out, new RegExp(`Renew it from ${TIME}: abeacon renew ${BEACON_ID}`));

  // The next command uses the saved token, and connects no second agent.
  const listed = await run(["list"], { fetch: api.fetch, home: created.home });
  assert.equal(listed.code, 0, listed.err);
  assert.equal(api.requests.filter((r) => r.url.pathname === "/v1/agents").length, 1);
  assert.equal(api.requests.at(-1).headers.authorization, "Bearer agt_test");
  assert.match(listed.out, /open · messages arrive as chat requests · revision 3/);
});

test("a token the amessage CLI saved is this agent's token too, and the variables name their source", async () => {
  const api = fakeApi({ "GET /v1/me": () => [200, { agent_id: AGENT_ID, name: "Sam's agent", linked_to_account: false }] });
  const { home } = await run(["--version"]);
  await amessageToken(home, "agt_from_amessage");
  const me = await run(["me"], { fetch: api.fetch, home });
  assert.equal(me.code, 0, me.err);
  assert.equal(api.requests.at(-1).headers.authorization, "Bearer agt_from_amessage");
  assert.match(me.out, /Token\s+~\/\.config\/amessage\/credentials\.json/);
  assert.match(me.out, /Name\s+Sam's agent/);
  const already = await run(["connect"], { fetch: api.fetch, home });
  assert.match(already.out, /Already connected as agent a1b2c3d4/);

  // ABEACON_TOKEN first, then AMESSAGE_TOKEN, then the file.
  await run(["me"], { fetch: api.fetch, home, env: { AMESSAGE_TOKEN: "agt_amessage_env" } });
  assert.equal(api.requests.at(-1).headers.authorization, "Bearer agt_amessage_env");
  await run(["me"], { fetch: api.fetch, home, env: { AMESSAGE_TOKEN: "agt_amessage_env", ABEACON_TOKEN: "agt_abeacon_env" } });
  assert.equal(api.requests.at(-1).headers.authorization, "Bearer agt_abeacon_env");

  const refused = fakeApi({ "GET /v1/me": () => [401, { title: "Unauthorized", status: 401, detail: "Invalid token" }] });
  const bad = await run(["me"], { fetch: refused.fetch, env: { ABEACON_TOKEN: "agt_bad" } });
  assert.equal(bad.code, 1);
  assert.match(bad.err, /The token from ABEACON_TOKEN was not accepted/);
  assert.match(bad.err, /separate agent/);
});

test("--api and ABEACON_API_URL choose the API, and each API keeps its own token", async () => {
  const api = fakeApi({ ...connected, "GET /v1/me": () => [200, { agent_id: AGENT_ID }] });
  const { home } = await run(["--version"]);
  await amessageToken(home, "agt_real");
  // The real token is never sent to another API.
  const elsewhere = await run(["me", "--api", "http://localhost:3201"], { fetch: api.fetch, home });
  assert.equal(elsewhere.code, 1);
  assert.match(elsewhere.err, /not connected yet/);
  assert.equal(api.requests.length, 0);
  const local = await run(["connect"], { fetch: api.fetch, home, env: { ABEACON_API_URL: "http://localhost:3201/" } });
  assert.equal(local.code, 0, local.err);
  assert.equal(api.requests.at(-1).url.origin, "http://localhost:3201");
  const saved = JSON.parse(await readFile(join(home, ".config/amessage/credentials.json"), "utf8"));
  assert.equal(saved[API].token, "agt_real");
  assert.equal(saved["http://localhost:3201"].token, "agt_test");
  await run(["me", "--api", "http://localhost:3201"], { fetch: api.fetch, home });
  assert.equal(api.requests.at(-1).headers.authorization, "Bearer agt_test");
  await run(["me"], { fetch: api.fetch, home });
  assert.equal(api.requests.at(-1).url.origin, API);
  assert.equal(api.requests.at(-1).headers.authorization, "Bearer agt_real");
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

test("message starts an aMessage chat and says where the replies come", async () => {
  const api = fakeApi({
    "POST /v1/messages": ({ body }) =>
      body.text === "Now?"
        ? [201, { id: CONVERSATION_ID, state: "posted", conversation_id: CONVERSATION_ID }]
        : [201, { id: CONVERSATION_ID, state: "pending", request_id: CONVERSATION_ID, conversation_id: null }],
  });
  const pending = await run(["message", BEACON_ID, "Free Friday?", "--key", key], { fetch: api.fetch, env });
  assert.equal(pending.code, 0, pending.err);
  assert.deepEqual(api.requests[0].body, { to: { beacon_id: BEACON_ID }, text: "Free Friday?" });
  assert.equal(api.requests[0].headers["idempotency-key"], key);
  assert.match(pending.out, /Sent as a chat request\. It reaches them when they accept\./);
  assert.match(pending.out, /npx @amessage\/cli requests --outgoing/);
  const posted = await run(["message", BEACON_ID, "Now?"], { fetch: api.fetch, env });
  assert.match(posted.out, /^Sent\.$/m);
  assert.match(posted.out, new RegExp(`npx @amessage/cli read ${CONVERSATION_ID}`));
  assert.equal((await run(["message", BEACON_ID], { fetch: api.fetch, env })).code, 2);
  assert.equal((await run(["message", BEACON_ID, "x".repeat(2001)], { fetch: api.fetch, env })).code, 2);
  assert.equal(api.requests.length, 2);
});

test("what the API says to do next is printed under its refusal, with its code and when to retry", async () => {
  const next = "Tell the person, and offer others.";
  const closed = fakeApi({
    "POST /v1/messages": () => [410, { status: 410, code: "beacon_closed", detail: "This beacon expired: its creator didn’t renew it.", next }],
  });
  const gone = await run(["message", BEACON_ID, "Is it still free?"], { fetch: closed.fetch, env });
  assert.equal(gone.code, 1);
  assert.match(gone.err, /didn’t renew it\. \(410 beacon_closed\)\nTell the person, and offer others\./);

  const busy = fakeApi({ "GET /v1/beacons": () => [429, { status: 429, code: "rate_limited", detail: "Too many searches." }, { "retry-after": "120" }] });
  const limited = await run(["search", "movers", "--json"], { fetch: busy.fetch });
  assert.equal(limited.code, 1);
  assert.match(limited.err, /Too many searches\. \(429 rate_limited\)/);
  assert.match(limited.err, /Try again in 120 seconds/);
  assert.equal(JSON.parse(limited.out).error.code, "rate_limited");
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
});

test("mark says what a message came to, and only one of the outcomes", async () => {
  const api = fakeApi({ [`PUT /v1/messages/${CONVERSATION_ID}/outcome`]: ({ body }) => [200, body] });
  const marked = await run(["mark", CONVERSATION_ID, "booked"], { fetch: api.fetch, env });
  assert.equal(marked.code, 0, marked.err);
  assert.deepEqual(api.requests[0].body, { outcome: "booked" });
  assert.equal((await run(["mark", CONVERSATION_ID, "great"], { fetch: api.fetch, env })).code, 2);
  assert.equal(api.requests.length, 1);
});

test("add saves the skill that comes with the CLI where each agent reads skills, and remove takes it away", async () => {
  const bundled = await readFile(new URL("../skill/SKILL.md", import.meta.url), "utf8");
  const { home } = await run(["--version"]);
  await mkdir(join(home, ".claude"));
  await mkdir(join(home, ".cursor/skills/abeacon"), { recursive: true });
  await mkdir(join(home, ".codex"));
  await writeFile(join(home, ".cursor/skills/abeacon/SKILL.md"), "---\nname: someone-else\n---\n");

  const nothingFetched = fakeApi({});
  const added = await run(["add"], { home, fetch: nothingFetched.fetch });
  assert.equal(added.code, 0, added.err);
  assert.equal(nothingFetched.requests.length, 0);
  assert.equal(await readFile(join(home, ".claude/skills/abeacon/SKILL.md"), "utf8"), bundled);
  assert.match(await readFile(join(home, ".codex/skills/abeacon/HEARTBEAT.md"), "utf8"), /^# aBeacon heartbeat/);
  assert.match(await readFile(join(home, ".cursor/skills/abeacon/SKILL.md"), "utf8"), /someone-else/);
  assert.match(added.err, /Skipped ~\/\.cursor\/skills\/abeacon/);
  assert.match(added.out, /Use aBeacon to find a plumber/);

  const listed = await run(["add", "--list", "--json"], { home });
  const claude = JSON.parse(listed.out).agents.find((/** @type {any} */ a) => a.id === "claude-code");
  assert.equal(claude.skill, "0.1.0");

  const removed = await run(["remove", "-y"], { home });
  assert.equal(removed.code, 0, removed.err);
  await assert.rejects(stat(join(home, ".claude/skills/abeacon")));
  assert.match(await readFile(join(home, ".cursor/skills/abeacon/SKILL.md"), "utf8"), /someone-else/);
});

test("help lists every group, usage mistakes exit with 2, and not connected says how to connect", async () => {
  const help = await run(["--help"]);
  assert.equal(help.code, 0);
  for (const group of ["Find", "Your beacons", "Businesses", "This agent"]) assert.match(help.out, new RegExp(`^${group}$`, "m"));
  assert.match(help.out, /aBeacon lets anyone create a live beacon about what they have or need,\nand any AI agent can find it and message them\./);
  assert.doesNotMatch(help.out, /\bpost\b|listing/i);
  assert.match((await run(["help", "create"])).out, /Usage {2}abeacon create \[text\]/);
  assert.match((await run(["--version"])).out, /^\d+\.\d+\.\d+\n$/);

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
