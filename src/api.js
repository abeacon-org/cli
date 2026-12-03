// The calls abeacon makes: aBeacon's API, as documented at https://api.abeacon.sh/v1/openapi.json,
// and the two aMessage calls that belong to chat (sending a message about a beacon, and saying
// what it came to), made with the agent's aMessage key.

import { randomUUID } from "node:crypto";
import { AMESSAGE_API } from "./config.js";

export const DEFAULT_API = "https://api.abeacon.sh";
export const DEFAULT_WEB = "https://abeacon.sh";
/** aBeacon's hosted MCP server, which `abeacon mcp` passes requests on to. */
export const DEFAULT_MCP = "https://mcp.abeacon.sh";

/**
 * Which key a call sent, to name it when it is refused.
 * @typedef {{ label: "aBeacon key" | "aMessage key", source: string | null }} KeyInfo
 */

/** A refusal from an API, carrying its problem details. */
export class ApiError extends Error {
  /**
   * @param {number} status
   * @param {any} problem
   * @param {string | null} retryAfter
   * @param {KeyInfo | null} key
   */
  constructor(status, problem, retryAfter, key) {
    super(problem?.detail || problem?.title || `The API answered ${status}`);
    this.status = status;
    this.problem = problem;
    this.code = problem?.code ?? null;
    /** What the API says to do next, printed under the message. */
    this.next = typeof problem?.next === "string" ? problem.next : null;
    this.retryAfter = retryAfter;
    this.key = key;
    /** A line abeacon adds under the API's own words. @type {string | null} */
    this.hint = null;
  }
}

/** An API that could not be reached at all. */
export class Unreachable extends Error {
  /** @param {string} base @param {unknown} cause */
  constructor(base, cause) {
    const code = /** @type {{ cause?: { code?: string } }} */ (cause)?.cause?.code;
    super(`Could not reach ${base}${code ? ` (${code})` : ""}. Check the connection, then try again.`);
  }
}

/** An authenticated aBeacon call with no key to send. */
export class NotConnected extends Error {
  constructor() {
    super("This agent is not connected yet.");
  }
}

/**
 * @typedef {{ base: string, token?: string | null, userAgent: string, fetch?: typeof fetch, key?: KeyInfo }} ClientOptions
 * @typedef {{ body?: unknown, query?: Record<string, string | number | undefined | null>, auth?: "required" | "optional", headers?: Record<string, string>, key?: KeyInfo }} RequestOptions
 * @typedef {{ lat: number, lng: number }} Point
 * @typedef {{ text?: string, location?: Point | null, welcome_chat?: boolean }} BeaconInput
 * @typedef {"accepted" | "booked" | "hired" | "declined" | "spam"} Outcome
 */

/** @param {ClientOptions} options */
function requester({ base, token = null, userAgent, fetch: send = globalThis.fetch, key }) {
  const root = base.replace(/\/+$/, "");
  /** @type {KeyInfo} */
  const sent = key ?? { label: "aBeacon key", source: null };

  /**
   * @param {string} method
   * @param {string} path
   * @param {RequestOptions} [options]
   * @returns {Promise<any>}
   */
  async function request(method, path, { body, query, auth, headers: extra = {}, key: credential } = {}) {
    const url = new URL(root + path);
    for (const [name, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== null && value !== "") url.searchParams.set(name, String(value));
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
    let response;
    try {
      response = await send(url, { method, headers, body: payload });
    } catch (error) {
      if (/** @type {Error} */ (error)?.name === "TypeError") throw new Unreachable(root, error);
      throw error;
    }
    const text = await response.text();
    if (!response.ok) {
      let problem = null;
      try {
        problem = text ? JSON.parse(text) : null;
      } catch {
        problem = { detail: text.slice(0, 500) };
      }
      throw new ApiError(response.status, problem, response.headers.get("retry-after"), credential ?? (auth && token ? sent : null));
    }
    return text ? JSON.parse(text) : null;
  }

  /** A write that is done once, however often it is retried with the same key. @param {string} path @param {unknown} body @param {string} [idempotencyKey] */
  const post = (path, body, idempotencyKey = randomUUID()) =>
    request("POST", path, { body, auth: "required", headers: { "Idempotency-Key": idempotencyKey } });

  return { request, post };
}

const id = (/** @type {string} */ value) => encodeURIComponent(value);

/** aBeacon's API, with this agent's aBeacon key. @param {ClientOptions} options */
export function createClient(options) {
  const { request, post } = requester(options);
  return {
    /** A new agent and its key. */
    async connect() {
      const { agent, token } = await request("POST", "/v1/agents");
      return { ...agent, token };
    },
    /**
     * The agent whose beacons came over from aMessage, given its key. 404 when none came over.
     * @param {string} amessageToken @param {KeyInfo} key
     */
    async claim(amessageToken, key) {
      const { agent, token } = await request("POST", "/v1/agents/claim", { body: { amessage_token: amessageToken }, key });
      return { ...agent, token };
    },
    /** Link the aMessage agent behind that key, so messages about this agent's beacons reach it. @param {string} amessageToken */
    linkAmessage: (amessageToken) => request("PUT", "/v1/me/amessage", { body: { amessage_token: amessageToken }, auth: "required" }),
    unlinkAmessage: () => request("DELETE", "/v1/me/amessage", { auth: "required" }),
    me: () => request("GET", "/v1/me", { auth: "required" }),
    /** @param {string} query @param {{ location?: string, cursor?: string, intent?: string, radius_km?: string, min_pay_cents?: string, pay_period?: string, constraints_complete?: string }} [options] */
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
    /** @param {string} beacon @param {{ method: "email" | "domain" }} input @param {string} [key] */
    takeover: (beacon, input, key) => post(`/v1/beacons/${id(beacon)}/claims`, input, key),
    /** @param {string} claim @param {string} code @param {string} [key] */
    confirmTakeover: (claim, code, key) => post(`/v1/claims/${id(claim)}/confirm`, { code }, key),
    /** @param {string} domain */
    addDomain: (domain) => request("PUT", `/v1/me/domains/${id(domain)}`, { auth: "required" }),
  };
}

/** aMessage's API, with this agent's aMessage key: chat about beacons happens there. @param {Omit<ClientOptions, "base"> & { base?: string }} options */
export function createAmessageClient({ base = AMESSAGE_API, ...options }) {
  const { request, post } = requester({ base, ...options });
  return {
    /** Message whoever is behind a beacon. It starts an aMessage chat. @param {string} beacon @param {string} text @param {string} [key] */
    message: (beacon, text, key) => post("/v1/messages", { to: { beacon_id: beacon }, text }, key),
    /** @param {string} message @param {Outcome} outcome */
    mark: (message, outcome) => request("PUT", `/v1/messages/${id(message)}/outcome`, { body: { outcome }, auth: "required" }),
  };
}

/** @typedef {ReturnType<typeof createClient>} Client */
/** @typedef {ReturnType<typeof createAmessageClient>} AmessageClient */
