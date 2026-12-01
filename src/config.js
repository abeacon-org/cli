// Where this machine keeps the keys.
//
// aBeacon issues its own agent keys (abk_…), kept in ~/.config/abeacon/credentials.json, one entry
// per API, so a local development API never borrows the real key. Messages about beacons go through
// aMessage with the agent's aMessage key, which abeacon only reads: from AMESSAGE_TOKEN, or where the
// amessage CLI saves it.

import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** aMessage's API: where messages about beacons are sent, and whose key abeacon reads. */
export const AMESSAGE_API = "https://api.amessage.sh";

/**
 * A setting from the environment, always named `ABEACON_<NAME>`. Empty when unset.
 * @param {NodeJS.ProcessEnv} env
 * @param {string} name
 */
export function setting(env, name) {
  return env[`ABEACON_${name}`]?.trim() || "";
}

/** The folder for an app's settings: `<XDG_CONFIG_HOME or ~/.config>/<app>`, or APPDATA on Windows. @param {NodeJS.ProcessEnv} env @param {string} home @param {string} app */
function appDir(env, home, app) {
  if (process.platform === "win32" && env.APPDATA?.trim()) return join(env.APPDATA.trim(), app);
  return join(env.XDG_CONFIG_HOME?.trim() || join(home, ".config"), app);
}

/**
 * @typedef {{ agent_id: string, token: string, connected_at: string }} Credentials
 * @param {NodeJS.ProcessEnv} env
 * @param {string} home
 */
export function configDir(env, home) {
  return setting(env, "CONFIG_DIR") || appDir(env, home, "abeacon");
}

/** @param {NodeJS.ProcessEnv} env @param {string} home */
export function credentialsFile(env, home) {
  return join(configDir(env, home), "credentials.json");
}

/** Where the amessage CLI keeps its key, as it decides it. @param {NodeJS.ProcessEnv} env @param {string} home */
export function amessageCredentialsFile(env, home) {
  return join(env.AMESSAGE_CONFIG_DIR?.trim() || appDir(env, home, "amessage"), "credentials.json");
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
  return typeof entry?.token === "string" && entry.token ? entry : null;
}

/** Save the key, keeping every other entry in the file as it was. @param {string} file @param {string} api @param {Credentials} credentials */
export async function saveCredentials(file, api, credentials) {
  const all = await readAll(file);
  all[api] = credentials;
  await writeAll(file, all);
}

/**
 * Forget the key for one API, keeping every other entry; the file goes once it is empty.
 * @param {string} file @param {string} api @returns {Promise<boolean>} whether there was a key
 */
export async function forgetCredentials(file, api) {
  const all = await readAll(file);
  if (!(api in all)) return false;
  delete all[api];
  if (Object.keys(all).length) await writeAll(file, all);
  else await rm(file, { force: true });
  return true;
}
