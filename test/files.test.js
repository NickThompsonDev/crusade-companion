const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const ArmoryFile = require("../src/ArmoryFile");
const KeyStore = require("../src/KeyStore");
const Settings = require("../src/Settings");
const WowFolder = require("../src/WowFolder");
const { tempDir, fakeWow, fakeCipher } = require("./helpers");

const CHARS = [
  { key: "amy apple", name: "Amy Apple", scanned: 1797143053, professions: [
    { code: "ta", skill: 150, max: 225, spells: [2387, 3915] },
    { code: "fi", skill: 1, max: 75, spells: [] },
  ] },
];

const RECIPES = [{ id: 49819, code: "ta", name: "Invoker's Cord", item: 215366, reagents: "4305:3,2321:1" }];

test("Armory.lua is only written when the addon ships it", () => {
  const forever = fakeWow(tempDir(), { armory: null });
  const file = new ArmoryFile(new WowFolder(forever).armoryFile);
  assert.deepEqual(file.write(CHARS, [], 100), { written: false, reason: "missing", at: null });
  assert.equal(fs.existsSync(file.file), false);
});

test("Armory.lua is written in the agreed layout, and rewritten only when the data changes", () => {
  const forever = fakeWow(tempDir());
  const file = new ArmoryFile(new WowFolder(forever).armoryFile);
  assert.deepEqual(file.write(CHARS, [], 100), { written: true, reason: "written", at: 100 });
  const text = fs.readFileSync(file.file, "utf8");
  assert.match(text, /^local _, CG = \.\.\.$/m);
  assert.match(text, /^ {2}v = 1,$/m);
  assert.match(text, /^ {2}at = 100,$/m);
  assert.match(text, /^ {4}\["amy apple"\] = \{ n = "Amy Apple", sc = 1797143053,$/m);
  assert.match(text, /^ {6}ta = \{ 150, 225, "2387,3915" \},$/m);
  assert.match(text, /^ {6}fi = \{ 1, 75, "" \},$/m);
  assert.doesNotMatch(text, /recipes = /);
  assert.deepEqual(file.write(CHARS, [], 200), { written: false, reason: "unchanged", at: 100 });
  const changed = [{ ...CHARS[0], scanned: 1797150000 }];
  assert.deepEqual(file.write(changed, [], 300), { written: true, reason: "written", at: 300 });
  assert.equal(fs.existsSync(`${file.file}.tmp`), false);
});

test("new recipes go in with their details, and each profession lists the ones known", () => {
  const forever = fakeWow(tempDir());
  const file = new ArmoryFile(new WowFolder(forever).armoryFile);
  const chars = [{ ...CHARS[0], professions: [{ code: "ta", skill: 150, max: 225, spells: [2387], fresh: [49819] }] }];
  file.write(chars, RECIPES, 100);
  const text = fs.readFileSync(file.file, "utf8");
  assert.match(text, /^ {6}ta = \{ 150, 225, "2387", "49819" \},$/m);
  assert.match(text, /^ {2}recipes = \{\n {4}\[49819\] = \{ "ta", "Invoker's Cord", 215366, "4305:3,2321:1" \},\n {2}\},$/m);
  assert.deepEqual(file.write(chars, [], 200), { written: true, reason: "written", at: 200 });
});

test("at always goes up, even for two changes in the same second", () => {
  const forever = fakeWow(tempDir(), { armory: "local _, CG = ...\nCG.ArmoryData = { v = 1, at = 0, chars = {} }\n" });
  const file = new ArmoryFile(new WowFolder(forever).armoryFile);
  assert.equal(file.write(CHARS, [], 500).at, 500);
  assert.equal(file.write([{ ...CHARS[0], scanned: 1 }], [], 500).at, 501);
  assert.equal(file.write([{ ...CHARS[0], scanned: 2 }], [], 400).at, 502);
});

test("Lua strings are escaped", () => {
  assert.equal(ArmoryFile.quote("a\"b\\c\nd"), "\"a\\\"b\\\\c\\nd\"");
});

test("keys are kept encrypted, and filled in from a key file only when none are saved", async () => {
  const dir = tempDir();
  const keyFile = path.join(dir, "battlenet.json");
  fs.writeFileSync(keyFile, JSON.stringify({ clientId: "file-id", clientSecret: "file-secret" }));
  const store = new KeyStore({ file: path.join(dir, "keys.json"), cipher: fakeCipher() });
  assert.equal(await store.prefill("battlenet", keyFile), true);
  assert.deepEqual(await store.get("battlenet"), { clientId: "file-id", clientSecret: "file-secret" });
  const saved = fs.readFileSync(path.join(dir, "keys.json"), "utf8");
  assert.ok(!saved.includes("file-secret"));
  await store.set("battlenet", { clientId: "typed-id", clientSecret: "typed-secret" });
  assert.equal(await store.prefill("battlenet", keyFile), false);
  const reopened = new KeyStore({ file: path.join(dir, "keys.json"), cipher: fakeCipher() });
  assert.deepEqual(await reopened.get("battlenet"), { clientId: "typed-id", clientSecret: "typed-secret" });
  assert.equal(reopened.clientIdOf("battlenet"), "typed-id");
});

test("a secret Windows asks to re-encrypt is saved again", async () => {
  const dir = tempDir();
  const cipher = fakeCipher();
  const store = new KeyStore({ file: path.join(dir, "keys.json"), cipher });
  await store.set("battlenet", { clientId: "id", clientSecret: "secret" });
  let encrypted = 0;
  cipher.decrypt = async data => ({ result: data.toString().replace(/^enc:/, ""), shouldReEncrypt: true });
  cipher.encrypt = async text => {
    encrypted++;
    return Buffer.from(`enc:${text}`);
  };
  assert.deepEqual(await store.get("battlenet"), { clientId: "id", clientSecret: "secret" });
  assert.equal(encrypted, 1);
});

test("no keys and no key file: nothing to fill in", async () => {
  const dir = tempDir();
  const store = new KeyStore({ file: path.join(dir, "keys.json"), cipher: fakeCipher() });
  assert.equal(await store.prefill("battlenet", path.join(dir, "missing.json")), false);
  assert.equal(await store.get("battlenet"), null);
});

test("settings keep known keys only and survive a restart", () => {
  const file = path.join(tempDir(), "settings.json");
  new Settings(file).update({ autoSyncHours: 12, nonsense: true });
  const again = new Settings(file);
  assert.equal(again.get("autoSyncHours"), 12);
  assert.equal(again.get("guild"), "crusade");
  assert.equal("nonsense" in again.all(), false);
});

test("the WoW folder is found from any folder in or above _forever_", () => {
  const forever = fakeWow(tempDir());
  assert.equal(WowFolder.resolve(forever), forever);
  assert.equal(WowFolder.resolve(path.dirname(forever)), forever);
  assert.equal(WowFolder.resolve(new WowFolder(forever).addonDir), forever);
  assert.equal(WowFolder.resolve(tempDir()), null);
  const seen = new WowFolder(forever).inspect();
  assert.deepEqual(seen, { root: forever, found: true, addonFound: true, addonVersion: "0.12.1", armoryReady: true,
    logsReady: true });
});
