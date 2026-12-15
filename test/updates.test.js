const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("events");
const AppUpdates = require("../src/AppUpdates");

/**
 * Stands in for electron-updater's autoUpdater: each check plays back the events a real check would send.
 */
class FakeUpdater extends EventEmitter {
  constructor() {
    super();
    this.checks = 0;
    this.installs = [];
    this.next = null;
    this.failure = null;
  }

  async checkForUpdates() {
    this.checks += 1;
    this.emit("checking-for-update");
    if (this.failure) {
      this.emit("error", this.failure);
      throw this.failure;
    }
    if (!this.next) {
      this.emit("update-not-available", { version: "0.2.2" });
      return;
    }
    this.emit("update-available", { version: this.next });
    [12.4, 12.9, 57.2].forEach(percent => this.emit("download-progress", { percent }));
    this.emit("update-downloaded", { version: this.next });
  }

  quitAndInstall(silent, runAfter) {
    this.installs.push({ silent, runAfter });
  }
}

function setup(options = {}) {
  const updater = new FakeUpdater();
  const entries = [];
  const log = { info: text => entries.push(["info", text]), warn: text => entries.push(["warn", text]) };
  const updates = new AppUpdates({ updater, installed: true, version: "0.2.2", log, now: () => 1000, ...options });
  return { updater, entries, updates };
}

test("a copy run from the source folder never checks or installs", async () => {
  const { updater, updates } = setup({ installed: false });
  updates.start();
  const snapshot = await updates.check();
  assert.strictEqual(snapshot.state, "source");
  assert.strictEqual(updater.checks, 0);
  assert.strictEqual(updates.install(), false);
  assert.strictEqual(updates.timers.length, 0);
});

test("the installed app downloads by itself and installs when it quits", () => {
  const { updater } = setup();
  assert.strictEqual(updater.autoDownload, true);
  assert.strictEqual(updater.autoInstallOnAppQuit, true);
  assert.strictEqual(updater.logger, null);
});

test("no new version: up to date, with the time it checked", async () => {
  const { updates, entries } = setup();
  const snapshot = await updates.check();
  assert.deepStrictEqual(snapshot, { state: "current", version: "0.2.2", next: null, percent: 0, checkedAt: 1000,
    error: null });
  assert.deepStrictEqual(entries, []);
});

test("a new version downloads, reports whole percents, then waits for a restart", async () => {
  const { updater, updates, entries } = setup();
  updater.next = "0.2.3";
  const seen = [];
  updates.on("changed", () => seen.push(`${updates.state}:${updates.percent}`));
  let ready = null;
  updates.on("ready", version => {
    ready = version;
  });
  const snapshot = await updates.check();
  assert.strictEqual(snapshot.state, "ready");
  assert.strictEqual(snapshot.next, "0.2.3");
  assert.strictEqual(ready, "0.2.3");
  assert.deepStrictEqual(seen, ["checking:0", "downloading:0", "downloading:12", "downloading:57", "ready:100"]);
  assert.deepStrictEqual(entries.map(([level]) => level), ["info", "info"]);
  assert.match(entries[1][1], /0\.2\.3 is ready/);
});

test("once a version is ready it isn't checked again, and installing restarts silently", async () => {
  const { updater, updates } = setup();
  updater.next = "0.2.3";
  await updates.check();
  await updates.check();
  assert.strictEqual(updater.checks, 1);
  assert.strictEqual(updates.install(), true);
  assert.deepStrictEqual(updater.installs, [{ silent: true, runAfter: true }]);
});

test("installing before anything is downloaded does nothing", async () => {
  const { updater, updates } = setup();
  await updates.check();
  assert.strictEqual(updates.install(), false);
  assert.deepStrictEqual(updater.installs, []);
});

test("failures log once in a row, keep only the first line, and clear when a check works", async () => {
  const { updater, updates, entries } = setup();
  updater.failure = new Error("net::ERR_INTERNET_DISCONNECTED\n    at SimpleURLLoaderWrapper.<anonymous>");
  const first = await updates.check();
  await updates.check();
  assert.strictEqual(first.state, "failed");
  assert.strictEqual(first.error, "net::ERR_INTERNET_DISCONNECTED");
  assert.strictEqual(entries.length, 1);
  assert.match(entries[0][1], /^Couldn't check for app updates \(net::ERR_INTERNET_DISCONNECTED\)/);
  updater.failure = null;
  assert.strictEqual((await updates.check()).state, "current");
  assert.strictEqual(updates.error, null);
  updater.failure = new Error("HttpError: 404");
  await updates.check();
  assert.strictEqual(entries.length, 2);
});

test("long error messages are cut short", () => {
  const text = AppUpdates.describe(new Error("x".repeat(400)));
  assert.strictEqual(text.length, 160);
  assert.ok(text.endsWith("..."));
});

test("start schedules the checks and stop clears them", () => {
  const { updates } = setup();
  updates.start();
  assert.strictEqual(updates.timers.length, 2);
  updates.stop();
  assert.strictEqual(updates.timers.length, 0);
});
