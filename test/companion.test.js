const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const Companion = require("../src/Companion");
const Settings = require("../src/Settings");
const AddonBlueCleanup = require("../src/blueposts/AddonBlueCleanup");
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

const OLD_POSTS = "-- Crusade Guild Hub: WoW Forever blue posts, written by Crusade Companion.\nlocal _, CG = ...\n" +
  "CG.BluePostsData = {\n  v = 1,\n  taken = 1766000000,\n  posts = { { id = 1 } },\n}\n";
const LISTED = ["Data\\Recipes.lua", "Data\\BluePosts.lua", "Modules\\BluePosts.lua"];

/**
 * An addon an older app wrote blue posts into: BluePosts.lua with posts, two pictures (one in the app's list), and
 * the app's picture list in its own folder.
 */
function setupOldBlue({ toc = LISTED, dataDir = tempDir(), extra = [] } = {}) {
  const forum = new FakeForum();
  const forever = fakeWow(tempDir(), { blue: OLD_POSTS, toc });
  const folder = new WowFolder(forever);
  fs.mkdirSync(folder.bluePicturesDir);
  fs.writeFileSync(path.join(folder.bluePicturesDir, "0123456789ab.tga"), "tga");
  fs.writeFileSync(path.join(folder.bluePicturesDir, "ba9876543210.tga"), "tga");
  extra.forEach(name => fs.writeFileSync(path.join(folder.bluePicturesDir, name), "theirs"));
  fs.writeFileSync(path.join(dataDir, "blue-pictures.json"),
    JSON.stringify({ pictures: { "0123456789ab": { url: "https://cdn.example/a.png", w: 1, h: 1, tw: 1, th: 1 } } }));
  const make = () => {
    const companion = new Companion({ dataDir, cipher: fakeCipher(), fetchImpl: forum.fetch,
      gameRunning: async () => false });
    companion.settings.update({ wowFolder: forever });
    return companion;
  };
  return { forum, forever, folder, dataDir, make };
}

test("blue posts stay in the app and nothing is written into the addon", async () => {
  const forum = new FakeForum();
  const forever = fakeWow(tempDir());
  const folder = new WowFolder(forever);
  const companion = new Companion({ dataDir: tempDir(), cipher: fakeCipher(), fetchImpl: forum.fetch,
    gameRunning: async () => false });
  companion.settings.update({ wowFolder: forever });
  forum.add(1);
  await companion.bluePosts.check();
  forum.add(2, { title: "WoW Forever Hotfixes" });
  await companion.bluePosts.check();

  const blue = companion.snapshot().bluePosts;
  assert.deepEqual(blue.posts.map(post => post.id), [2, 1]);
  assert.equal(blue.unread, 1);
  assert.equal("delivery" in blue, false);
  assert.equal("blueToAddon" in companion.snapshot().settings, false);
  assert.equal(fs.existsSync(folder.bluePostsFile), false);
  assert.equal(fs.existsSync(folder.bluePicturesDir), false);
});

test("while the .toc lists BluePosts.lua, it is emptied and the pictures go, checked again at each start",
  async () => {
    const old = setupOldBlue({ extra: ["notes.txt"] });
    const armory = fs.readFileSync(old.folder.armoryFile, "utf8");
    const companion = old.make();

    assert.equal(companion.cleanUpAddonBluePosts(), "waiting");
    assert.equal(fs.readFileSync(old.folder.bluePostsFile, "utf8"), AddonBlueCleanup.STUB);
    assert.deepEqual(fs.readdirSync(old.folder.bluePicturesDir), ["notes.txt"], "files the app didn't make stay");
    assert.equal(fs.readFileSync(old.folder.armoryFile, "utf8"), armory);
    assert.match(companion.log.recent().at(-1).text, /Took the blue posts out of the addon/);
    assert.equal(fs.existsSync(path.join(old.dataDir, "blue-pictures.json")), true);

    const restarted = old.make();
    assert.equal(restarted.cleanUpAddonBluePosts(), "waiting");
    assert.equal(fs.readFileSync(old.folder.bluePostsFile, "utf8"), AddonBlueCleanup.STUB);
    assert.equal(restarted.log.recent().some(entry => /Took the blue posts/.test(entry.text)), false,
      "nothing to say when it was already emptied");
  });

test("once the .toc stops listing BluePosts.lua, the file is deleted and the cleanup is remembered", async () => {
  const old = setupOldBlue();
  assert.equal(old.make().cleanUpAddonBluePosts(), "waiting");

  fs.writeFileSync(old.folder.tocFile,
    "## Title: Crusade\n## Version: 0.28.0\nData\\Recipes.lua\nModules\\BluePosts.lua\n");
  assert.equal(old.make().cleanUpAddonBluePosts(), "done");
  assert.equal(fs.existsSync(old.folder.bluePostsFile), false);
  assert.equal(fs.existsSync(old.folder.bluePicturesDir), false, "the emptied picture folder goes too");
  assert.equal(fs.existsSync(path.join(old.dataDir, "blue-pictures.json")), false);
  assert.equal(fs.existsSync(old.folder.armoryFile), true);
  assert.equal(fs.existsSync(old.folder.recipesFile), true);
  assert.equal(fs.existsSync(old.folder.warcraftLogsFile), true);

  fs.writeFileSync(old.folder.bluePostsFile, AddonBlueCleanup.STUB);
  assert.equal(old.make().cleanUpAddonBluePosts(), "done");
  assert.equal(fs.existsSync(old.folder.bluePostsFile), true,
    "after it's done, the addon folder isn't touched again");
});

test("an addon that never listed BluePosts.lua is cleaned at once, and a missing addon is tried again later",
  async () => {
    const old = setupOldBlue({ toc: ["Data\\Recipes.lua"] });
    const companion = old.make();
    assert.equal(companion.cleanUpAddonBluePosts(), "done");
    assert.equal(fs.existsSync(old.folder.bluePostsFile), false);
    assert.equal(fs.existsSync(old.folder.bluePicturesDir), false);

    const lost = new Companion({ dataDir: tempDir(), cipher: fakeCipher(), gameRunning: async () => false });
    assert.equal(lost.cleanUpAddonBluePosts(), "no-addon");
    assert.equal(lost.blueCleanup.done(), false);
  });

test("a setting this version dropped is forgotten", () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ blueToAddon: false, autoSyncHours: 12 }));
  const settings = new Settings(path.join(dir, "settings.json"));
  assert.equal(settings.get("autoSyncHours"), 12);
  assert.equal("blueToAddon" in settings.all(), false);
});
