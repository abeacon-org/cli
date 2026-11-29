import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { main } from "../src/main.js";

export const API = "https://api.abeacon.sh";
export const AMESSAGE = "https://api.amessage.sh";
export const SITE = "https://abeacon.sh";
export const BEACON_ID = "76a21240-f7e2-40f3-b45c-1a28aa6dc4b2";
export const CONVERSATION_ID = "0b6d1c1e-7a52-4c55-9f0e-3b1a2c4d5e6f";
export const AGENT_ID = "a1b2c3d4-0000-4000-8000-000000000001";
export const AMESSAGE_AGENT_ID = "47f77742-0000-4000-8000-000000000002";

const WORDS = "Example Plumbing, Austin. Repairs, repipes and water heaters. Email quotes@example.com.";

/** A beacon as search and GET /v1/beacons/{id} answer it. @param {Record<string, any>} [beacon] */
export function publicBeacon(beacon = {}) {
  return {
    id: BEACON_ID,
    url: `https://abeacon.sh/beacon/${BEACON_ID}`,
    beacon: {
      text: WORDS,
      location: { lat: 30.2416, lng: -97.7695, updated: "2026-10-19T16:00:00Z" },
      expires: "2026-10-19T17:00:00Z",
      ...beacon,
    },
    verification: { issuer: "abeacon.sh", description: "Nothing about who made this was checked. Active 9 days. Never reported." },
  };
}

/** One of this agent's beacons, as GET /v1/me/beacons lists it. @param {Record<string, any>} [overrides] */
export function ownBeacon(overrides = {}) {
  return {
    id: BEACON_ID,
    visibility: "open",
    messageable: true,
    published: publicBeacon(),
    latest_revision: 3,
    latest_text: WORDS,
    review: "passed",
    review_reason: null,
    welcome_chat: false,
    renew_from: "2026-10-19T16:45:00Z",
    deletes_at: null,
    etag: '"3"',
    ...overrides,
  };
}

/**
 * A fake of both APIs. Each route answers `METHOD /path` (aBeacon, or whichever API --api names) or
 * `METHOD https://api.amessage.sh/path` (aMessage only) with a status and body. A plain path never
 * answers for aMessage's host, so a test sees which host each call went to. Every request is kept.
 * @param {Record<string, (request: { body: any, headers: Record<string, string>, url: URL }) => [number, unknown, Record<string, string>?]>} routes
 */
export function fakeApi(routes) {
  /** @type {{ method: string, url: URL, headers: Record<string, string>, body: any }[]} */
  const requests = [];
  /** @type {typeof fetch} */
  const fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
    let body = init.body;
    if (typeof body === "string" && headers["content-type"] === "application/json") body = JSON.parse(body);
    requests.push({ method, url, headers, body });
    const route = routes[`${method} ${url.origin}${url.pathname}`] ?? (url.origin === AMESSAGE ? undefined : routes[`${method} ${url.pathname}`]);
    if (!route) return new Response(JSON.stringify({ title: "Not Found", status: 404, code: "not_found", detail: "No route" }), { status: 404 });
    const [status, payload, extra] = route({ body, headers, url });
    const text = typeof payload === "string" ? payload : JSON.stringify(payload);
    return new Response(status === 204 ? null : text, { status, headers: extra });
  };
  return { fetch, requests };
}

/**
 * abeacon.sh serving an aBeacon skill, for `abeacon add` to download.
 * @param {string} [version]
 */
export function skillSite(version = "0.2.1") {
  const skill = `---\nname: abeacon\nmetadata:\n  version: "${version}"\n---\n# aBeacon\n`;
  const heartbeat = "# aBeacon heartbeat\n";
  const site = fakeApi({ [`GET ${SITE}/skill.md`]: () => [200, skill], [`GET ${SITE}/heartbeat.md`]: () => [200, heartbeat] });
  return { ...site, skill, heartbeat };
}

/** Write an aMessage key where the amessage CLI saves it. @param {string} home @param {string} token */
export async function amessageKey(home, token) {
  const dir = join(home, ".config/amessage");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "credentials.json"), JSON.stringify({ [AMESSAGE]: { agent_id: AMESSAGE_AGENT_ID, token, connected_at: "2026-11-20T10:00:00Z" } }));
}

/** A fresh, empty home folder. */
export const freshHome = () => mkdtemp(join(tmpdir(), "abeacon-cli-"));

/**
 * Run the CLI with captured output and a throwaway home folder. The environment is only what the
 * test gives, so keys are looked for where they are by default: ~/.config/abeacon and ~/.config/amessage.
 * @param {string[]} argv
 * @param {{ fetch?: typeof fetch, env?: Record<string, string>, home?: string, stdin?: string, cwd?: string }} [options]
 */
export async function run(argv, options = {}) {
  const home = options.home ?? (await freshHome());
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let out = "";
  let err = "";
  stdout.on("data", (chunk) => (out += chunk));
  stderr.on("data", (chunk) => (err += chunk));
  const stdin = Object.assign(Readable.from(options.stdin === undefined ? [] : [options.stdin]), { isTTY: false });
  const code = await main(argv, {
    env: { ...options.env },
    home,
    cwd: options.cwd ?? home,
    fetch: options.fetch ?? (async () => new Response("{}", { status: 500 })),
    stdin,
    stdout: Object.assign(stdout, { isTTY: false, columns: 80 }),
    stderr: Object.assign(stderr, { isTTY: false }),
  });
  return { code, out, err, home };
}
