// Where this machine keeps the agent's token.
//
// Beacons run on the aMessage API, and an agent has one token for both: messaging a beacon starts
// an aMessage chat, and its replies come to the same agent. So abeacon reads and saves the token
// where the amessage CLI does, in the same file and the same shape, one entry per API, so a local
// development API never borrows the real token.

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * A setting from the environment: `ABEACON_<NAME>`, else `AMESSAGE_<NAME>`, since the agent and
 * its token are shared with aMessage. Empty when neither is set.
 * @param {NodeJS.ProcessEnv} env
 * @param {string} name
 */
export function setting(env, name) {
  return env[`ABEACON_${name}`]?.trim() || env[`AMESSAGE_${name}`]?.trim() || "";
}

/** Which variable a setting came from, to name it in messages. @param {NodeJS.ProcessEnv} env @param {string} name */
export function settingName(env, name) {
  return env[`ABEACON_${name}`]?.trim() ? `ABEACON_${name}` : `AMESSAGE_${name}`;
}

/**
 * @typedef {{ agent_id: string, token: string, connected_at: string }} Credentials
 * @param {NodeJS.ProcessEnv} env
 * @param {string} home
 */
export function configDir(env, home) {
  const chosen = setting(env, "CONFIG_DIR");
  if (chosen) return chosen;
  if (process.platform === "win32" && env.APPDATA?.trim()) return join(env.APPDATA.trim(), "amessage");
  return join(env.XDG_CONFIG_HOME?.trim() || join(home, ".config"), "amessage");
}

/** @param {NodeJS.ProcessEnv} env @param {string} home */
export function credentialsFile(env, home) {
  return join(configDir(env, home), "credentials.json");
}

/** @param {string} file @returns {Promise<Record<string, any>>} */
async function readAll(file) {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return {};
    throw new Error(`Could not read ${file}. Fix or delete it, then try again.`);
  }
}

/** @param {string} file @param {Record<string, any>} all */
async function writeAll(file, all) {
  await mkdir(join(file, ".."), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, file);
}

/** @param {string} file @param {string} api @returns {Promise<Credentials | null>} */
export async function loadCredentials(file, api) {
  const entry = (await readAll(file))[api];
  return entry?.token ? entry : null;
}

/** Save the token, keeping every other entry in the file as it was. @param {string} file @param {string} api @param {Credentials} credentials */
export async function saveCredentials(file, api, credentials) {
  const all = await readAll(file);
  all[api] = credentials;
  await writeAll(file, all);
}
