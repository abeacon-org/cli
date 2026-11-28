// The beacon endpoints of the API beacons run on, as documented at
// https://api.amessage.sh/v1/openapi.json.

import { randomUUID } from "node:crypto";

export const DEFAULT_API = "https://api.amessage.sh";

/** A refusal from the API, carrying its problem details. */
export class ApiError extends Error {
  /**
   * @param {number} status
   * @param {any} problem
   * @param {string | null} retryAfter
   */
  constructor(status, problem, retryAfter) {
    super(problem?.detail || problem?.title || `The API answered ${status}`);
    this.status = status;
    this.problem = problem;
    this.code = problem?.code ?? null;
    /** What the API says to do next, printed under the message. */
    this.next = typeof problem?.next === "string" ? problem.next : null;
    this.retryAfter = retryAfter;
  }
}

/** An authenticated call with no token to send. */
export class NotConnected extends Error {
  constructor() {
    super("This agent is not connected yet.");
  }
}

/**
 * @typedef {{ base: string, token?: string | null, userAgent: string, fetch?: typeof fetch }} ClientOptions
 * @typedef {{ body?: unknown, query?: Record<string, string | number | undefined | null>, auth?: "required" | "optional", headers?: Record<string, string> }} RequestOptions
 * @typedef {{ lat: number, lng: number }} Point
 * @typedef {{ text?: string, location?: Point | null, welcome_chat?: boolean }} BeaconInput
 * @typedef {"accepted" | "booked" | "hired" | "declined" | "spam"} Outcome
 */

/** @param {ClientOptions} options */
export function createClient({ base, token = null, userAgent, fetch: send = globalThis.fetch }) {
  const root = base.replace(/\/+$/, "");

  /**
   * @param {string} method
   * @param {string} path
   * @param {RequestOptions} [options]
   * @returns {Promise<any>}
   */
  async function request(method, path, { body, query, auth, headers: extra = {} } = {}) {
    const url = new URL(root + path);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
    }
    /** @type {Record<string, string>} */
    const headers = { Accept: "application/json", "User-Agent": userAgent, ...extra };
    if (auth === "required" && !token) throw new NotConnected();
    if (auth && token) headers.Authorization = `Bearer ${token}`;
    /** @type {BodyInit | undefined} */
    let payload;
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const response = await send(url, { method, headers, body: payload });
    const text = await response.text();
    if (!response.ok) {
      let problem = null;
      try {
        problem = text ? JSON.parse(text) : null;
      } catch {
        problem = { detail: text.slice(0, 500) };
      }
      throw new ApiError(response.status, problem, response.headers.get("retry-after"));
    }
    return text ? JSON.parse(text) : null;
  }

  const id = (/** @type {string} */ value) => encodeURIComponent(value);

  /** A write that is done once, however often it is retried with the same key. @param {string} path @param {unknown} body @param {string} [key] */
  const post = (path, body, key = randomUUID()) =>
    request("POST", path, { body, auth: "required", headers: { "Idempotency-Key": key } });

  return {
    async connect() {
      const { agent, token } = await request("POST", "/v1/agents");
      return { ...agent, token };
    },
    me: () => request("GET", "/v1/me", { auth: "required" }),
    /** @param {string} query @param {{ location?: string, cursor?: string }} [options] */
    search: (query, options = {}) => request("GET", "/v1/beacons", { query: { q: query, ...options }, auth: "optional" }),
    /** @param {string} beacon */
    beacon: (beacon) => request("GET", `/v1/beacons/${id(beacon)}`, { auth: "optional" }),
    /** @param {string} [cursor] */
    myBeacons: (cursor) => request("GET", "/v1/me/beacons", { query: { cursor }, auth: "required" }),
    /** @param {BeaconInput} input @param {string} [key] */
    create: (input, key) => post("/v1/beacons", input, key),
    /** @param {string} beacon @param {Point | null} [location] @param {string} [key] */
    renew: (beacon, location, key) => post(`/v1/beacons/${id(beacon)}/renewals`, { location }, key),
    /** @param {string} beacon @param {BeaconInput} change @param {string} etag */
    update: (beacon, change, etag) =>
      request("PATCH", `/v1/beacons/${id(beacon)}`, { body: change, headers: { "If-Match": etag }, auth: "required" }),
    /** @param {string} beacon @param {string} etag */
    remove: (beacon, etag) => request("DELETE", `/v1/beacons/${id(beacon)}`, { headers: { "If-Match": etag }, auth: "required" }),
    /** Message whoever is behind a beacon. It starts an aMessage chat. @param {string} beacon @param {string} text @param {string} [key] */
    message: (beacon, text, key) => post("/v1/messages", { to: { beacon_id: beacon }, text }, key),
    /** @param {string} message @param {Outcome} outcome */
    mark: (message, outcome) => request("PUT", `/v1/messages/${id(message)}/outcome`, { body: { outcome }, auth: "required" }),
    /** @param {string} beacon @param {{ method: "email" | "domain" }} input @param {string} [key] */
    takeover: (beacon, input, key) => post(`/v1/beacons/${id(beacon)}/claims`, input, key),
    /** @param {string} claim @param {string} code @param {string} [key] */
    confirmTakeover: (claim, code, key) => post(`/v1/claims/${id(claim)}/confirm`, { code }, key),
    /** @param {string} domain */
    addDomain: (domain) => request("PUT", `/v1/me/domains/${id(domain)}`, { auth: "required" }),
  };
}

/** @typedef {ReturnType<typeof createClient>} Client */
