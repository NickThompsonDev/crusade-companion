const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const SyncPlan = require("../src/warcraftlogs/SyncPlan");
const ReportLink = require("../src/warcraftlogs/ReportLink");
const WarcraftLogsFile = require("../src/warcraftlogs/WarcraftLogsFile");
const WarcraftLogsState = require("../src/warcraftlogs/WarcraftLogsState");
const WarcraftLogsSync = require("../src/warcraftlogs/WarcraftLogsSync");
const WowFolder = require("../src/WowFolder");
const { WarcraftLogsClient } = require("../src/warcraftlogs/WarcraftLogsClient");
const { tempDir, fakeWow, FakeWarcraftLogs, rawReport, raiderNames } = require("./helpers");

const START = Date.parse("2026-12-09T23:44:00Z");
const DAY = 86400000;
const NAMES = raiderNames(12);
const EVERYONE = NAMES.map((_, i) => i);
const TEN = EVERYONE.slice(0, 10);

function epic(id, itemLevel = 66) {
  return { id, quality: 4, itemLevel };
}

function blue(id) {
  return { id, quality: 3, itemLevel: 60 };
}

/**
 * Three raids: one tagged to the guild (with loot seen on players), one only the rankings credit to the guild, and
 * one only a raider's character page lists.
 */
function fakeLogs() {
  const logs = new FakeWarcraftLogs();
  logs.addReport(rawReport("AAAAAAAA1", { start: START, players: NAMES, title: "Crusade Ony", fights: [
    { id: 1, encounterID: 251084, name: "Onyxia", kill: false, hp: 31.5, from: 0, to: 60000, players: EVERYONE },
    { id: 2, encounterID: 251084, name: "Onyxia", kill: true, from: 120000, to: 300000, players: EVERYONE },
    { id: 3, encounterID: 3337, name: "Bandalar, Summit Guardian", kill: false, hp: 50, from: 400000, to: 460000,
      players: EVERYONE },
    { id: 4, encounterID: 777, name: "Dungeon Boss", kill: true, from: 500000, to: 520000, players: [0, 1, 2, 3, 4] },
    { id: 5, encounterID: 3338, name: "Small Pull", kill: true, from: 600000, to: 620000, players: [0, 1, 2, 3, 4, 5] },
  ] }), { tagged: true });
  logs.gear.set("AAAAAAAA1", [
    { fight: 1, sourceID: 100, gear: [blue(1001)] },
    { fight: 1, sourceID: 101, gear: [blue(1002)] },
    { fight: 2, sourceID: 100, gear: [blue(1001), epic(250002)] },
    { fight: 3, sourceID: 100, gear: [blue(1001), epic(250002), epic(250001), { id: 0 }] },
    { fight: 3, sourceID: 101, gear: [blue(1002), epic(31890), epic(250003, 60)] },
  ]);
  logs.ranked.set("AAAAAAAA1", [{ id: 501, name: "RaiderA" }, { id: 502, name: "RaiderB" }]);
  logs.addReport(rawReport("BBBBBBBB2", { start: START + DAY, players: NAMES, title: "Hyjal night", by: "Esfand",
    fights: [{ id: 7, encounterID: 3337, name: "Bandalar, Summit Guardian", kill: true, from: 0, to: 200000,
      players: TEN }] }));
  logs.fightRankings.set(3337, [
    { guild: { id: FakeWarcraftLogs.GUILD }, startTime: START + DAY, report: { code: "BBBBBBBB2" } },
    { guild: { id: 1 }, startTime: START + DAY, report: { code: "XXXXXXXX0" } },
  ]);
  logs.addReport(rawReport("CCCCCCCC3", { start: START + 2 * DAY, players: NAMES, title: "Barrow pug", by: "Marockle",
    fights: [{ id: 2, encounterID: 3483, name: "Gloomlurker", kill: true, from: 0, to: 90000, players: TEN }] }));
  logs.characters.set(501, [
    { code: "CCCCCCCC3", startTime: START + 2 * DAY, endTime: START + 2 * DAY + 90000 },
    { code: "OLDOLDOLD", startTime: Date.parse("2026-11-20T00:00:00Z"), endTime: 0 },
  ]);
  return logs;
}

function setup() {
  const logs = fakeLogs();
  const folder = new WowFolder(fakeWow(tempDir()));
  const state = new WarcraftLogsState(path.join(tempDir(), "warcraftlogs-state.json"));
  const client = new WarcraftLogsClient({ clientId: "id", clientSecret: "secret", fetchImpl: logs.fetch });
  const run = plan => new WarcraftLogsSync({ client, state, plan, guildId: FakeWarcraftLogs.GUILD,
    file: new WarcraftLogsFile(folder.warcraftLogsFile) }).run();
  const text = () => fs.readFileSync(folder.warcraftLogsFile, "utf8");
  return { logs, folder, state, run, text };
}

test("a full search finds tagged, rankings-only and raider-only reports and writes them for the addon", async () => {
  const { state, run, text } = setup();
  const result = await run(SyncPlan.full());
  assert.deepEqual(result.reports.map(r => r.code), ["AAAAAAAA1", "BBBBBBBB2", "CCCCCCCC3"]);
  assert.equal(result.file.reason, "written");
  assert.deepEqual(result.skipped, []);
  const lua = text();
  assert.match(lua, /^local _, CG = \.\.\.$/m);
  assert.match(lua, /^CG\.WarcraftLogsData = \{$/m);
  assert.match(lua, new RegExp(`^  taken = ${result.file.at},$`, "m"));
  assert.match(lua, new RegExp(`code = "AAAAAAAA1", title = "Crusade Ony", by = "Surian", z = "Onyxia", t = ${START / 1000},`));
  assert.match(lua, /players = \{ "RaiderA", "RaiderB", .*"RaiderL" \},/);
  assert.match(lua, /\{ e = 251084, z = "Onyxia's Lair", b = "Onyxia", kill = false, hp = 31\.5, s = \d+, f = \d+, p = "1;2;3;4;5;6;7;8;9;10;11;12" \}/);
  assert.match(lua, /b = "Bandalar, Summit Guardian", kill = false, hp = 50/);
  assert.match(lua, /z = "Barrow Deeps", b = "Gloomlurker", kill = true, hp = 0/);
  assert.doesNotMatch(lua, /Dungeon Boss|Small Pull|XXXXXXXX0|OLDOLDOLD/);
  assert.deepEqual(state.characters[501], { name: "RaiderA", reports: ["AAAAAAAA1"] });
  assert.equal(state.reports.AAAAAAAA1.ranked, true);
});

test("loot is an epic first worn after a kill, filed under the last boss killed", async () => {
  const { run, text } = setup();
  const result = await run(SyncPlan.full());
  const ony = result.reports.find(r => r.code === "AAAAAAAA1");
  assert.deepEqual(ony.loot, [{ p: "RaiderA", i: 250001, il: 66, k: 2, s: (START + 400000) / 1000 }]);
  assert.match(text(), new RegExp(`\\{ p = "RaiderA", i = 250001, il = 66, k = 2, s = ${(START + 400000) / 1000} \\}`));
});

test("a sync with nothing new reads no report again and leaves the file alone", async () => {
  const { logs, run } = setup();
  const first = await run(SyncPlan.full());
  logs.queries = [];
  const again = await run(SyncPlan.quick("the game started"));
  assert.equal(logs.count("masterData"), 0);
  assert.equal(again.fetched, 0);
  assert.deepEqual(again.file, { written: false, reason: "unchanged", at: first.file.at });
});

test("a report that grew is read again and the addon gets a newer file", async () => {
  const { logs, run, text } = setup();
  const first = await run(SyncPlan.full());
  const ony = logs.reports.get("AAAAAAAA1");
  ony.fights.push({ ...ony.fights[2], id: 6, kill: true, bossPercentage: 0, startTime: 700000, endTime: 900000 });
  ony.endTime = START + 900000;
  logs.guildReports[0].endTime = ony.endTime;
  const again = await run(SyncPlan.quick("the game started"));
  assert.equal(again.fetched, 1);
  assert.equal(again.file.reason, "written");
  assert.ok(again.file.at > first.file.at);
  assert.equal((text().match(/b = "Bandalar, Summit Guardian", kill = true/g) || []).length, 2);
});

test("with the search budget used up, the sync goes on with the reports it remembers", async () => {
  const { logs, run } = setup();
  await run(SyncPlan.full());
  logs.searchBudgetGone = true;
  const result = await run(SyncPlan.full());
  assert.deepEqual(result.skipped, ["guild reports", "rankings", "raiders' reports"]);
  assert.equal(result.reports.length, 3);
  assert.equal(result.file.reason, "unchanged");
});

test("after a kill, the sync says whether a report has it", async () => {
  const { run } = setup();
  await run(SyncPlan.full());
  const seen = START + 300000 + 120000;
  const found = await run(SyncPlan.afterKill({ encounter: 1084, boss: "Onyxia", seen }, ["RaiderB", "Nobody"]));
  assert.equal(found.kill.found, true);
  assert.equal(found.kill.report.code, "AAAAAAAA1");
  const later = await run(SyncPlan.afterKill({ encounter: 251084, boss: "Onyxia", seen: seen + 3600000 }, []));
  assert.deepEqual(later.kill, { found: false, boss: "Onyxia" });
});

test("a shared report Warcraft Logs won't open is left out without stopping the sync", async () => {
  const { run } = setup();
  const result = await run(SyncPlan.add(["ZZZZZZZZ9"]));
  assert.deepEqual(result.unreadable, [{ code: "ZZZZZZZZ9", error: "This report does not exist or is private." }]);
  assert.equal(result.reports.length, 2);
});

test("an addon without WarcraftLogs.lua is left alone", async () => {
  const folder = new WowFolder(fakeWow(tempDir(), { logs: null }));
  const file = new WarcraftLogsFile(folder.warcraftLogsFile);
  assert.deepEqual(file.write([]), { written: false, reason: "missing", at: null });
  assert.equal(fs.existsSync(folder.warcraftLogsFile), false);
  assert.equal(folder.inspect().logsReady, false);
});

test("taken always goes up, even twice in one second", () => {
  const folder = new WowFolder(fakeWow(tempDir()));
  const file = new WarcraftLogsFile(folder.warcraftLogsFile);
  const report = { code: "AAAAAAAA1", title: "a \"quoted\"\\ title\nline", by: "", z: "", t: 1, players: ["Xeno Zero"],
    fights: [{ e: 1, z: "Onyxia's Lair", b: "Onyxia", kill: true, hp: 0, s: 1, f: 2, p: "1" }], loot: [] };
  const first = file.write([report], 2000000000);
  const second = file.write([{ ...report, title: "changed" }], 2000000000);
  assert.equal(second.at, first.at + 1);
  assert.match(WarcraftLogsFile.render([report], 5), /title = "a \\"quoted\\"\\\\ title\\nline"/);
});

test("the old script's state is taken over once, and an older cache is read again", () => {
  const dir = tempDir();
  const old = path.join(dir, "wcl-state.json");
  fs.writeFileSync(old, JSON.stringify({ version: 3, characters: { 7: { name: "A", reports: ["R"] } },
    reports: { R: { endTime: 5, report: null } } }));
  const state = new WarcraftLogsState(path.join(dir, "app", "warcraftlogs-state.json"));
  assert.deepEqual(state.adopt(old), { reports: 1, characters: 1 });
  assert.equal(state.reports.R.stale, true);
  assert.equal(state.adopt(old), null);
  assert.equal(new WarcraftLogsState(state.file).characters[7].name, "A");
});

test("report links and codes are read the way people paste them", () => {
  assert.equal(ReportLink.code(" https://forever.warcraftlogs.com/reports/kHrfWwh2nG93tjDF#fight=3 "), "kHrfWwh2nG93tjDF");
  assert.equal(ReportLink.code("kHrfWwh2nG93tjDF"), "kHrfWwh2nG93tjDF");
  assert.equal(ReportLink.code("https://example.com/"), null);
  assert.equal(ReportLink.url("javascript:alert(1)"), null);
  assert.equal(ReportLink.url("kHrfWwh2nG93tjDF"), "https://forever.warcraftlogs.com/reports/kHrfWwh2nG93tjDF");
});

test("keys Warcraft Logs refuses are reported in plain words", async () => {
  const logs = new FakeWarcraftLogs();
  logs.tokenStatus = 401;
  const client = new WarcraftLogsClient({ clientId: "id", clientSecret: "bad", fetchImpl: logs.fetch });
  await assert.rejects(client.token(), /didn't accept these API keys/);
});
