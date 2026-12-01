// `abeacon mcp`: a local MCP server over stdio for hosts that start servers as commands. aBeacon's
// MCP server is hosted at mcp.abeacon.sh and keeps no session, so each JSON-RPC message read from
// stdin is POSTed there as it is, with the agent's key when there is one, and each answer is
// written back as one line. Nothing else goes to stdout: notes go to stderr.

import { createInterface } from "node:readline";

/**
 * @param {{
 *   url: string, token: string | null, userAgent: string, fetch: typeof fetch,
 *   input: NodeJS.ReadableStream, output: NodeJS.WritableStream, warn: (line: string) => void,
 * }} options
 * @returns {Promise<void>} once stdin closes and every answer is written
 */
export async function serveMcp({ url, token, userAgent, fetch: send, input, output, warn }) {
  const write = (/** @type {unknown} */ message) => output.write(`${JSON.stringify(message)}\n`);
  /** @type {Promise<unknown>[]} */
  const pending = [];
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    pending.push(forward(line).catch((error) => warn(`abeacon mcp: ${error?.message ?? error}`)));
  }
  await Promise.all(pending);

  /** @param {string} line */
  async function forward(line) {
    /** @type {any} */
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    }
    const ids = (Array.isArray(message) ? message : [message]).filter((m) => m && m.id !== undefined && m.method).map((m) => m.id);
    /** @type {Record<string, string>} */
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "User-Agent": userAgent,
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    /** @type {Response} */
    let response;
    try {
      response = await send(url, { method: "POST", headers, body: line });
    } catch (error) {
      const code = /** @type {any} */ (error)?.cause?.code;
      for (const id of ids) write({ jsonrpc: "2.0", id, error: { code: -32603, message: `Could not reach ${url}${code ? ` (${code})` : ""}` } });
      return;
    }
    const type = response.headers.get("content-type") ?? "";
    const body = await response.text();
    if (type.includes("text/event-stream")) {
      for (const event of body.split(/\r?\n\r?\n/)) {
        const data = event
          .split(/\r?\n/)
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trimStart())
          .join("\n");
        if (data) output.write(`${JSON.stringify(JSON.parse(data))}\n`);
      }
      return;
    }
    if (body.trim() && type.includes("json")) {
      const answer = JSON.parse(body);
      // An answer that is a JSON-RPC message (or a batch of them) goes back as it is.
      if (Array.isArray(answer) || answer?.jsonrpc) return write(answer);
    }
    if (response.ok || !ids.length) return;
    const problem = body && type.includes("json") ? JSON.parse(body) : null;
    const reason = problem?.detail || problem?.title || `mcp.abeacon.sh answered ${response.status}`;
    for (const id of ids) write({ jsonrpc: "2.0", id, error: { code: -32603, message: reason } });
  }
}
