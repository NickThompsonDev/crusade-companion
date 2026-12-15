const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { EventEmitter } = require("events");
const AfterKill = require("../src/game/AfterKill");
const CombatLogTail = require("../src/game/CombatLogTail");
const GameLauncher = require("../src/game/GameLauncher");
const GameWatcher = require("../src/game/GameWatcher");
const KillReader = require("../src/game/KillReader");
const WowFolder = require("../src/WowFolder");
const { tempDir, fakeWow } = require("./helpers");

const STAMP = "12/10/2026 21:33:12.1234-5  ";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function hit(who, guid) {
  return `${STAMP}SPELL_DAMAGE,${guid},"${who}-Forever-US",0x512,0x0,Creature-0-1-2-3-4-5,"Onyxia",0xa48,0x0,1,"Hit",0x1,100`;
}

function fakeLog() {
  const lines = [];
  return { lines, info: text => lines.push(text), warn: text => lines.push(text), error: text => lines.push(text) };
}

test("raid boss kills are read from the combat log, with the players seen", () => {
  const reader = new KillReader();
  let kills = reader.read([
    `${STAMP}ENCOUNTER_START,1084,"Onyxia",3,25,249`,
    hit("Abernathi", "Player-4372-0A1B2C3D"),
    hit("Mizandry", "Player-4372-0A1B2C3E"),
    hit("Abernathi", "Player-4372-0A1B2C3D"),
    `${STAMP}ENCOUNTER_END,1084,"Onyxia",3,25,1,312000`,
  ], 1000);
  assert.deepEqual(kills, [{ encounter: 1084, boss: "Onyxia", players: ["Abernathi", "Mizandry"], seen: 1000 }]);
  kills = reader.read([`${STAMP}ENCOUNTER_START,1084,"Onyxia",3,25,249`, hit("Abernathi", "Player-1-2"),
    `${STAMP}ENCOUNTER_END,1084,"Onyxia",3,25,0,170790`]);
  assert.equal(kills.length, 0, "a wipe is no kill");
  kills = reader.read([`${STAMP}ENCOUNTER_START,2001,"Dungeon Boss",1,5,33`,
    `${STAMP}ENCOUNTER_END,2001,"Dungeon Boss",1,5,1,60000`]);
  assert.equal(kills.length, 0, "a five-player boss is no raid kill");
  kills = reader.read([`${STAMP}ENCOUNTER_END,3105,"Bandalar, Summit Guardian",3,20,1,200000`]);
  assert.equal(kills[0].boss, "Bandalar, Summit Guardian");
  assert.deepEqual(kills[0].players, []);
  kills = reader.read([`${STAMP}ENCOUNTER_START,1084,"Onyxia",3,25,249`, hit("Late", "Player-1-2"),
    `${STAMP}ENCOUNTER_START,1085,"Other",3,25,249`, `${STAMP}ENCOUNTER_END,1084,"Onyxia",3,25,1,1000`]);
  assert.deepEqual(kills[0].players, [], "players of another fight are not given to the kill");
});

test("the combat log is followed from its end, and a new log from its start", async () => {
  const dir = tempDir();
  const old = path.join(dir, "WoWCombatLog-121026_200000.txt");
  fs.writeFileSync(old, `${STAMP}ENCOUNTER_END,1084,"Onyxia",3,25,1,1000\n`);
  fs.writeFileSync(path.join(dir, "Client.log"), "not a combat log\n");
  const tail = new CombatLogTail(dir);
  assert.deepEqual(tail.lines(), [], "a log already there is read from its end");
  fs.appendFileSync(old, "line one\nline tw");
  assert.deepEqual(tail.lines(), ["line one"]);
  fs.appendFileSync(old, "o\n");
  assert.deepEqual(tail.lines(), ["line two"], "a line written in two parts comes out whole");
  assert.deepEqual(tail.lines(), []);
  await sleep(30);
  const fresh = path.join(dir, "WoWCombatLog-121026_220000.txt");
  fs.writeFileSync(fresh, "first\nsecond\n");
  assert.deepEqual(tail.lines(), ["first", "second"], "a log that appears later is read from its start");
  fs.writeFileSync(fresh, "new\n");
  assert.deepEqual(tail.lines(), ["new"], "a log that was started over is read from its start");
  fs.appendFileSync(fresh, "Ræðué 中\n");
  assert.deepEqual(tail.lines(), ["Ræðué 中"]);
  assert.deepEqual(new CombatLogTail(path.join(dir, "missing")).lines(), []);
});

test("a kill's logs are looked up after the grace period, and a second kill moves it back", async () => {
  const looks = [];
  const log = fakeLog();
  const after = new AfterKill({ log, grace: () => 200, lookUp: async (kill, players) => {
    looks.push({ kill, players });
    return "found";
  } });
  after.add({ encounter: 1, boss: "First", players: ["A"], seen: Date.now() });
  await sleep(100);
  const second = Date.now();
  after.add({ encounter: 2, boss: "Second", players: ["B", "A"], seen: second });
  assert.equal(after.pending().boss, "Second");
  assert.equal(after.pending().due, second + 200);
  await sleep(140);
  assert.equal(looks.length, 0, "the second kill moved the lookup back");
  await sleep(200);
  assert.equal(looks.length, 1);
  assert.equal(looks[0].kill.boss, "Second");
  assert.deepEqual(looks[0].players, ["A", "B"]);
  assert.equal(after.pending(), null);
  assert.match(log.lines[0], /^First down \(1 player seen\)\. Looking up the raid's logs at /);
});

test("a kill no log has yet is looked up three times in all", async () => {
  const looks = [];
  const log = fakeLog();
  const after = new AfterKill({ log, grace: () => 5, lookAgain: 30, lookUp: async kill => {
    looks.push(kill.boss);
    return "missing";
  } });
  after.add({ encounter: 4, boss: "Gloomlurker", players: [], seen: Date.now() });
  await sleep(20);
  assert.equal(after.pending().tries, 1);
  await sleep(90);
  assert.deepEqual(looks, ["Gloomlurker", "Gloomlurker", "Gloomlurker"]);
  assert.equal(after.pending(), null);
  assert.ok(log.lines.some(line => /Still no log with the Gloomlurker kill after 3 looks/.test(line)));
});

test("a kill while waiting to look again starts a new wait with both raids' players", async () => {
  const looks = [];
  const answers = ["missing", "found"];
  const after = new AfterKill({ log: fakeLog(), grace: () => 20, lookAgain: 5000, lookUp: async (kill, players) => {
    looks.push({ boss: kill.boss, players });
    return answers.shift();
  } });
  after.add({ encounter: 6, boss: "Missing", players: ["X"], seen: Date.now() });
  await sleep(40);
  assert.equal(after.pending().tries, 1);
  after.add({ encounter: 7, boss: "Next", players: ["Y"], seen: Date.now() });
  assert.equal(after.pending().tries, 0);
  await sleep(40);
  assert.deepEqual(looks[1], { boss: "Next", players: ["X", "Y"] });
  after.cancel();
});

test("the watcher notices the game starting and closing, and reads kills while it runs", async () => {
  const forever = fakeWow(tempDir());
  const folder = new WowFolder(forever);
  fs.mkdirSync(folder.logsDir);
  let running = false;
  const log = fakeLog();
  const watcher = new GameWatcher({ folder: () => folder, gameRunning: async () => running, log });
  const events = [];
  watcher.on("game-started", () => events.push("started"));
  watcher.on("kill", kill => events.push(kill.boss));
  await watcher.check();
  assert.deepEqual(events, []);
  running = true;
  await watcher.check();
  assert.deepEqual(events, ["started"]);
  const late = new GameWatcher({ folder: () => folder, gameRunning: async () => true, log: fakeLog() });
  await late.check();
  assert.deepEqual(late.log.lines, ["WoW Forever is running."], "a game already open when the app starts");
  const file = path.join(folder.logsDir, "WoWCombatLog-121326_200000.txt");
  fs.writeFileSync(file, `${STAMP}ENCOUNTER_START,1084,"Onyxia",3,25,249\n${hit("Abernathi", "Player-1-2")}\n` +
    `${STAMP}ENCOUNTER_END,1084,"Onyxia",3,25,1,1000\n`);
  await watcher.check();
  assert.deepEqual(events, ["started", "Onyxia"]);
  assert.equal(watcher.snapshot().combatLog.name, "WoWCombatLog-121326_200000.txt");
  running = false;
  await watcher.check();
  assert.deepEqual(log.lines, ["WoW Forever started.", "WoW Forever closed."]);
  assert.equal(watcher.snapshot().gameRunning, false);
});

test("Play starts the game through Battle.net, or opens Battle.net when it's closed", async () => {
  const folder = new WowFolder(fakeWow(tempDir()));
  const spawned = [];
  const spawnImpl = (exe, args, options) => {
    spawned.push({ exe, args, cwd: options.cwd });
    const child = new EventEmitter();
    child.unref = () => {};
    return child;
  };
  const open = new Set(["Battle.net.exe"]);
  const launcher = new GameLauncher({ folder: () => folder, log: fakeLog(), spawnImpl,
    running: async exe => open.has(exe), findLauncher: () => "D:\\Battle.net\\Battle.net.exe" });
  assert.equal(await launcher.play(), "started");
  assert.deepEqual(spawned[0], { exe: folder.gameExe, args: ["-launcherlogin", "-uid", "wowf"], cwd: folder.root });
  open.delete("Battle.net.exe");
  assert.equal(await launcher.play(), "launcher");
  assert.equal(spawned[1].exe, "D:\\Battle.net\\Battle.net.exe");
  open.add("Wow.exe");
  assert.equal(await launcher.play(), "running");
  assert.equal(spawned.length, 2);
});
