const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const Companion = require("../src/Companion");
const WowFolder = require("../src/WowFolder");
const { tempDir, fakeWow, fakeCipher, FakeBlizzard, rosterMember, professionsBody, recipeId, recipeBody,
  FakeWarcraftLogs, rawReport, raiderNames, FakeForum } = require("./helpers");

const RAID_START = Date.parse("2026-12-09T23:44:00Z");

/**
 * An app with Warcraft Logs keys in its key folder, the old sync script's state beside them, and one raid on
 * Warcraft Logs.
 */
async function setupLogs({ keys = true } = {}) {
  const forever = fakeWow(tempDir());
  const players = raiderNames(10);
  const logs = new FakeWarcraftLogs().addReport(rawReport("AAAAAAAA1", { start: RAID_START, players,
    title: "Crusade Ony", fights: [{ id: 2, encounterID: 251084, name: "Onyxia", kill: true, from: 0, to: 300000,
      players: players.map((_, i) => i) }] }), { tagged: true });
  const prefillDir = tempDir();
  if (keys) fs.writeFileSync(path.join(prefillDir, "warcraftlogs.json"), JSON.stringify({ clientId: "wid", clientSecret: "ws" }));
  fs.writeFileSync(path.join(prefillDir, "wcl-state.json"), JSON.stringify({ version: 4,
    characters: { 9: { name: "RaiderA", reports: ["OLDREPORT1"] } }, reports: { OLDREPORT1: { endTime: 1, report: null } } }));
  const companion = new Companion({ dataDir: tempDir(), cipher: fakeCipher(), prefillDir, fetchImpl: logs.fetch,
    gameRunning: async () => false });
  companion.settings.update({ wowFolder: forever });
  await companion.prefillKeys();
  companion.adoptOldLogs();
  return { companion, logs, forever };
}

test("Warcraft Logs keys and the old script's raiders are taken over", async () => {
  const { companion } = await setupLogs();
  const snap = companion.snapshot();
  assert.equal(snap.keys.warcraftlogs.clientId, "wid");
  assert.equal(companion.logsState.characters[9].name, "RaiderA");
  assert.equal(snap.warcraftLogs.blocker, null);
  assert.deepEqual(snap.blockers, ["Add your Battle.net API keys on the API Keys page."]);
});

test("the game starting syncs Warcraft Logs once, not again within 10 minutes", async () => {
  const { companion, logs, forever } = await setupLogs();
  companion.gameStarted();
  await companion.warcraftLogs.queue;
  const snap = companion.snapshot().warcraftLogs;
  assert.equal(snap.lastRun.ok, true);
  assert.equal(snap.lastRun.why, "the game started");
  assert.equal(snap.reports[0].kills, 1);
  assert.match(fs.readFileSync(new WowFolder(forever).warcraftLogsFile, "utf8"), /code = "AAAAAAAA1"/);
  const sent = logs.queries.length;
  companion.gameStarted();
  await companion.warcraftLogs.queue;
  assert.equal(logs.queries.length, sent);
  assert.match(companion.log.recent().at(-1).text, /less than 10 minutes ago/);
});

test("a kill's lookup says whether its logs are in, and tells the window when they are", async () => {
  const { companion } = await setupLogs();
  const told = [];
  companion.on("kill-found", found => told.push(found));
  const seen = RAID_START + 300000 + 60000;
  assert.equal(await companion.lookUpKill({ encounter: 1084, boss: "Onyxia", seen }, []), "found");
  assert.deepEqual(told, [{ boss: "Onyxia", code: "AAAAAAAA1", title: "Crusade Ony", by: "Surian", sent: true }]);
  assert.equal(await companion.lookUpKill({ encounter: 1084, boss: "Onyxia", seen: seen + 7200000 }, []), "missing");
});

test("a shared report is added once, and links that aren't reports are refused", async () => {
  const { companion } = await setupLogs();
  assert.equal((await companion.addReport("https://example.com/")).ok, false);
  assert.deepEqual(await companion.addReport("https://forever.warcraftlogs.com/reports/AAAAAAAA1#fight=2"),
    { ok: true, message: "Added \"Crusade Ony\" by Surian." });
  assert.match((await companion.addReport("AAAAAAAA1")).message, /^Already in the list/);
  assert.match((await companion.addReport("ZZZZZZZZ9")).error, /couldn't open that report/);
});

test("without Warcraft Logs keys the game start sends nothing and Settings says what's missing", async () => {
  const { companion, logs } = await setupLogs({ keys: false });
  companion.gameStarted();
  await companion.warcraftLogs.queue;
  assert.equal(logs.queries.length, 0);
  assert.ok(companion.snapshot().blockers.includes("Add your Warcraft Logs API keys on the API Keys page."));
});

async function setup({ armory } = {}) {
  const forever = fakeWow(tempDir(), armory === undefined ? {} : { armory });
  const blizzard = new FakeBlizzard()
    .on("/data/wow/guild/crusade/roster", { members: [rosterMember("Amy", "Apple")] })
    .on("/profile/wow/character/amy-apple/professions",
      professionsBody({ Tailoring: ["Linen Cloak", "Runecloth Bag", "Faction Banner"], Mining: ["Mining"] }))
    .on(`/data/wow/recipe/${recipeId("Runecloth Bag")}`,
      recipeBody("Runecloth Bag", 14046, [{ id: 14048, quantity: 5 }]))
    .on(`/data/wow/recipe/${recipeId("Faction Banner")}`, recipeBody("Faction Banner", 2));
  const prefillDir = tempDir();
  fs.writeFileSync(path.join(prefillDir, "battlenet.json"), JSON.stringify({ clientId: "id", clientSecret: "s" }));
  const companion = new Companion({ dataDir: tempDir(), cipher: fakeCipher(), prefillDir, fetchImpl: blizzard.fetch });
  companion.settings.update({ wowFolder: forever });
  await companion.prefillKeys();
  return { companion, forever, blizzard };
}

test("a sync writes the addon's Armory.lua, matching twins by item and sending new recipes", async () => {
  const { companion, forever, blizzard } = await setup();
  await companion.syncArmory("manual");
  const snap = companion.snapshot();
  assert.equal(snap.armory.lastRun.ok, true);
  assert.equal(snap.armory.lastGood.characters, 1);
  assert.equal(snap.armory.lastGood.file.reason, "written");
  assert.deepEqual(snap.armory.lastGood.unmatched.map(u => u.name), ["Runecloth Bag"]);
  const text = fs.readFileSync(new WowFolder(forever).armoryFile, "utf8");
  const bag = recipeId("Runecloth Bag");
  assert.match(text, /\["amy apple"\]/);
  assert.match(text, new RegExp(`ta = \\{ 150, 225, "2387,1263425", "${bag}" \\}`));
  assert.match(text, /mi = \{ 150, 225, "" \}/);
  assert.match(text, new RegExp(`\\[${bag}\\] = \\{ "ta", "Runecloth Bag", 14046, "14048:5" \\}`));
  assert.equal(snap.keys.battlenet.clientId, "id");
  blizzard.requests = [];
  await companion.syncArmory("manual");
  assert.equal(companion.snapshot().armory.lastGood.file.reason, "unchanged");
  assert.equal(blizzard.requests.filter(r => r.url.includes("/recipe/")).length, 0);
});

test("saved data from the first version is read again, keeping the run history", () => {
  const old = { roster: { modified: "x", members: [] }, chars: { a: { professions: [{ recipes: ["Linen Cloak"] }] } },
    lastRun: { at: 5, ok: true }, lastGood: { at: 5 } };
  const upgraded = Companion.upgrade(old);
  assert.equal(upgraded.version, Companion.STATE_VERSION);
  assert.deepEqual(upgraded.chars, {});
  assert.equal(upgraded.roster, null);
  assert.deepEqual(upgraded.lastRun, { at: 5, ok: true });
  assert.equal(Companion.upgrade(upgraded), upgraded);
});

test("an addon without Armory.lua is left alone, and the sync still runs", async () => {
  const { companion, forever } = await setup({ armory: null });
  await companion.syncArmory("manual");
  assert.equal(companion.snapshot().armory.lastGood.file.reason, "missing");
  assert.equal(fs.existsSync(new WowFolder(forever).armoryFile), false);
});

test("a failed sync is shown and retried sooner than a good one", async () => {
  const { companion, blizzard } = await setup();
  blizzard.on("/data/wow/guild/crusade/roster", 503);
  await companion.syncArmory("manual");
  const snap = companion.snapshot();
  assert.equal(snap.armory.lastRun.ok, false);
  assert.match(snap.armory.lastRun.error, /roster/);
  assert.ok(snap.armory.nextAt - snap.armory.lastRun.at <= Companion.RETRY_AFTER_FAILURE_MS);
});

test("without keys the app says what's missing instead of syncing", async () => {
  const forever = fakeWow(tempDir());
  const companion = new Companion({ dataDir: tempDir(), cipher: fakeCipher(), fetchImpl: new FakeBlizzard().fetch });
  companion.settings.update({ wowFolder: forever });
  assert.match(companion.blocker(), /Battle\.net API keys/);
  await companion.syncArmory("manual");
  assert.equal(companion.snapshot().armory.lastRun, null);
});

test("keys are saved only when Battle.net accepts them", async () => {
  const { companion, blizzard } = await setup();
  blizzard.tokenStatus = 401;
  const refused = await companion.saveKeys("battlenet", { clientId: "new", clientSecret: "bad" });
  assert.equal(refused.ok, false);
  assert.equal(companion.keys.clientIdOf("battlenet"), "id");
  blizzard.tokenStatus = 200;
  assert.deepEqual(await companion.saveKeys("battlenet", { clientId: " new ", clientSecret: "good" }), { ok: true });
  assert.equal(companion.keys.clientIdOf("battlenet"), "new");
});

test("a folder outside any WoW Forever install is refused", async () => {
  const { companion } = await setup();
  assert.equal(companion.updateSettings({ wowFolder: tempDir() }).ok, false);
});

const BLUE_STUB = "local _, CG = ...\nCG.BluePostsData = { v = 1, taken = 0, posts = {}, contexts = {} }\n";

function setupBlue({ blue = BLUE_STUB } = {}) {
  const forum = new FakeForum();
  const forever = fakeWow(tempDir(), { blue });
  const companion = new Companion({ dataDir: tempDir(), cipher: fakeCipher(), fetchImpl: forum.fetch,
    gameRunning: async () => false });
  companion.settings.update({ wowFolder: forever });
  return { forum, companion, file: new WowFolder(forever).bluePostsFile };
}

test("blue posts go into the addon's file, and a new one is marked unseen there", async () => {
  const { forum, companion, file } = setupBlue();
  forum.add(1);
  await companion.bluePosts.check();
  await companion.blueDelivering;
  assert.match(fs.readFileSync(file, "utf8"), /id = 1, topic = 1001, n = 1, at = \d+, seen = true,/);

  forum.add(2, { title: "WoW Forever Hotfixes" });
  await companion.bluePosts.check();
  await companion.blueDelivering;

  const lua = fs.readFileSync(file, "utf8");
  assert.match(lua, /id = 2, topic = 1002, n = 1, at = \d+, seen = false,/);
  assert.match(lua, /title = "WoW Forever Hotfixes"/);
  assert.equal(companion.log.recent().at(-1).text,
    "Sent the new blue post to the addon. It shows it at your next login or /reload.");
  assert.equal(companion.snapshot().bluePosts.delivery.reason, "written");

  companion.bluePosts.markRead(2);
  await companion.blueDelivering;
  assert.match(fs.readFileSync(file, "utf8"), /id = 2, topic = 1002, n = 1, at = \d+, seen = true,/);
});

test("an addon without BluePosts.lua is left alone, and turning it off stops sending", async () => {
  const { forum, companion, file } = setupBlue({ blue: null });
  forum.add(1);
  await companion.bluePosts.check();
  await companion.blueDelivering;
  forum.add(2);
  await companion.bluePosts.check();
  await companion.blueDelivering;
  assert.equal(fs.existsSync(file), false);
  assert.match(companion.log.recent().at(-1).text, /can't take blue posts yet/);

  const other = setupBlue();
  other.companion.updateSettings({ blueToAddon: false });
  other.forum.add(1);
  await other.companion.bluePosts.check();
  await other.companion.blueDelivering;
  assert.equal(fs.readFileSync(other.file, "utf8"), BLUE_STUB);
  assert.equal(other.companion.snapshot().bluePosts.delivery.reason, "off");
});
