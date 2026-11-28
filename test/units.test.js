import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { bundledSkill, SKILL, skillName, skillVersion } from "../src/agents.js";
import { DEFAULT_API } from "../src/api.js";
import { AMESSAGE_API, amessageCredentialsFile, configDir, setting } from "../src/config.js";
import { detectAgent, negativeValues } from "../src/main.js";
import { ago, clean } from "../src/output.js";
import { uuidIn } from "../src/refs.js";

test("ids come out of links", () => {
  assert.equal(uuidIn("https://abeacon.sh/beacon/76A21240-F7E2-40F3-B45C-1A28AA6DC4B2"), "76a21240-f7e2-40f3-b45c-1a28aa6dc4b2");
  assert.equal(uuidIn("https://amessage.sh/beacon/76a21240-f7e2-40f3-b45c-1a28aa6dc4b2"), "76a21240-f7e2-40f3-b45c-1a28aa6dc4b2");
  assert.equal(uuidIn("not an id"), null);
});

test("the agent running the CLI is named from its environment", () => {
  assert.equal(detectAgent({ CLAUDECODE: "1" }), "claude-code");
  assert.equal(detectAgent({ CODEX_SANDBOX: "seatbelt" }), "codex");
  assert.equal(detectAgent({ AI_AGENT: "My Agent/2" }), "My-Agent-2");
  assert.equal(detectAgent({}), null);
});

test("settings are ABEACON_ only: an AMESSAGE_ one never stands in for aBeacon's", () => {
  assert.equal(setting({ ABEACON_TOKEN: " b " }, "TOKEN"), "b");
  assert.equal(setting({ AMESSAGE_TOKEN: "a" }, "TOKEN"), "");
  assert.equal(setting({ ABEACON_TOKEN: "  ", AMESSAGE_TOKEN: "a" }, "TOKEN"), "");
  assert.equal(setting({ AMESSAGE_API_URL: "http://localhost:3201" }, "API_URL"), "");
  assert.equal(setting({}, "TOKEN"), "");
});

test("aBeacon's key is kept in its own folder, and aMessage's is read where the amessage CLI keeps it", () => {
  if (process.platform !== "win32") {
    assert.equal(configDir({}, "/home/me"), "/home/me/.config/abeacon");
    assert.equal(configDir({ XDG_CONFIG_HOME: "/xdg" }, "/home/me"), "/xdg/abeacon");
    assert.equal(amessageCredentialsFile({}, "/home/me"), "/home/me/.config/amessage/credentials.json");
    assert.equal(amessageCredentialsFile({ XDG_CONFIG_HOME: "/xdg" }, "/home/me"), "/xdg/amessage/credentials.json");
  }
  assert.equal(configDir({ AMESSAGE_CONFIG_DIR: "/elsewhere" }, "/home/me").endsWith("abeacon"), true);
  assert.equal(configDir({ ABEACON_CONFIG_DIR: "/mine" }, "/home/me"), "/mine");
  assert.equal(amessageCredentialsFile({ AMESSAGE_CONFIG_DIR: "/chat", ABEACON_CONFIG_DIR: "/mine" }, "/home/me"), join("/chat", "credentials.json"));
  assert.equal(AMESSAGE_API, "https://api.amessage.sh");
  assert.equal(DEFAULT_API, "https://api.abeacon.sh");
});

test("the skill that ships is named abeacon, with a version, and only names commands that exist", async () => {
  const skill = await bundledSkill();
  assert.equal(SKILL, "abeacon");
  assert.equal(skillName(skill.files["SKILL.md"]), "abeacon");
  assert.match(skill.version ?? "", /^\d+\.\d+\.\d+$/);
  assert.equal(skillVersion('---\nname: abeacon\nmetadata:\n  version: "1.2.0"\n---\n'), "1.2.0");
  const { commands } = await import("../src/commands.js");
  for (const file of Object.values(skill.files)) {
    for (const [, name] of file.matchAll(/(?<![\w/@-])abeacon ([a-z]+)/g)) assert.ok(commands[name], `the skill names abeacon ${name}`);
  }
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.ok(pkg.files.includes("skill"), "the skill ships in the package");
  assert.equal(skill.version, pkg.version, "the skill's version is the CLI's");
  for (const file of Object.values(skill.files)) assert.doesNotMatch(file, /api\.amessage\.sh\/v1\/beacons|amessage\.sh\/beacon\//, "beacons live on aBeacon now");
});

test("a location's age reads in seconds, minutes, hours, then days", () => {
  const now = new Date("2026-10-22T12:00:00Z");
  assert.equal(ago("2026-10-22T11:59:52Z", now), "8 seconds ago");
  assert.equal(ago("2026-10-22T11:59:00Z", now), "1 minute ago");
  assert.equal(ago("2026-10-22T09:00:00Z", now), "3 hours ago");
  assert.equal(ago("2026-10-20T12:00:00Z", now), "2 days ago");
});

test("text from strangers loses control characters and direction marks", () => {
  assert.equal(clean("a\x1b[2Jb‮c\nd"), "a[2Jbc\nd");
});

test("a negative number after an option is its value", () => {
  const options = { lat: { type: "string" }, lng: { type: "string" }, yes: { type: "boolean" } };
  assert.deepEqual(negativeValues(["x", "--lat", "30.2", "--lng", "-97.7"], options), ["x", "--lat", "30.2", "--lng=-97.7"]);
  assert.deepEqual(negativeValues(["--yes", "-1"], options), ["--yes", "-1"]);
  assert.deepEqual(negativeValues(["--", "--lng", "-97.7"], options), ["--", "--lng", "-97.7"]);
});
