const path = require("path");
const { EventEmitter } = require("events");
const ActivityLog = require("./ActivityLog");
const ArmoryExport = require("./ArmoryExport");
const ArmoryFile = require("./ArmoryFile");
const ArmorySync = require("./ArmorySync");
const JsonStore = require("./JsonStore");
const KeyStore = require("./KeyStore");
const RecipeBook = require("./RecipeBook");
const RecipeDetails = require("./RecipeDetails");
const Settings = require("./Settings");
const WowFolder = require("./WowFolder");
const AfterKill = require("./game/AfterKill");
const BluePictures = require("./blueposts/BluePictures");
const BluePosts = require("./blueposts/BluePosts");
const BluePostsFile = require("./blueposts/BluePostsFile");
const GameLauncher = require("./game/GameLauncher");
const GameProcess = require("./game/GameProcess");
const GameWatcher = require("./game/GameWatcher");
const ReportLink = require("./warcraftlogs/ReportLink");
const SyncPlan = require("./warcraftlogs/SyncPlan");
const WarcraftLogs = require("./warcraftlogs/WarcraftLogs");
const WarcraftLogsState = require("./warcraftlogs/WarcraftLogsState");
const { BattleNetClient } = require("./BattleNetClient");
const { WarcraftLogsClient } = require("./warcraftlogs/WarcraftLogsClient");

/**
 * The app without its window: settings, keys, the Armory and Warcraft Logs syncs and when they run, the watch on the
 * game, and WoW Forever's blue posts (shown here and sent to the addon). The Electron shell (main.js) shows its
 * snapshot and passes on the person's clicks. It emits "changed" whenever the snapshot changes, "kill-found" when a boss kill's logs are in, and
 * "blue-posts" when blue posts new to the app arrive.
 */
class Companion extends EventEmitter {
  static TICK_MS = 60 * 1000;
  static FIRST_SYNC_DELAY_MS = 5 * 1000;
  static RETRY_AFTER_FAILURE_MS = 30 * 60 * 1000;
  static PROGRESS_THROTTLE_MS = 250;
  static STATE_VERSION = 2;
  static SERVICES = Object.freeze({ battlenet: "Battle.net", warcraftlogs: "Warcraft Logs" });

  /**
   * @param {object} options
   * @param {string} options.dataDir where settings, keys, state and the log are kept
   * @param {object} options.cipher see KeyStore
   * @param {string|null} [options.prefillDir] a folder with key files to fill in from (battlenet.json,
   *   warcraftlogs.json) and the old wcl-sync.js state to take over
   * @param {typeof fetch} [options.fetchImpl]
   * @param {() => Promise<boolean>} [options.gameRunning]
   * @param {import("./blueposts/PictureDecoder")|null} [options.pictureDecoder] reads blue post pictures for the
   *   addon; without one the addon shows their captions
   * @param {string} [options.version]
   */
  constructor({ dataDir, cipher, prefillDir = null, fetchImpl = fetch,
    gameRunning = () => GameProcess.running(GameProcess.GAME), pictureDecoder = null, version = "0.0.0" }) {
    super();
    this.version = version;
    this.fetchImpl = fetchImpl;
    this.prefillDir = prefillDir;
    this.settings = new Settings(path.join(dataDir, "settings.json"));
    this.keys = new KeyStore({ file: path.join(dataDir, "keys.json"), cipher });
    this.log = new ActivityLog(path.join(dataDir, "companion.log"));
    this.stateStore = new JsonStore(path.join(dataDir, "armory-state.json"), () => ({}));
    this.state = Companion.upgrade(this.stateStore.load());
    this.logsState = new WarcraftLogsState(path.join(dataDir, "warcraftlogs-state.json"));
    this.running = false;
    this.progress = null;
    this.timer = null;
    this.pendingChange = null;
    this.warcraftLogs = new WarcraftLogs({ state: this.logsState, keys: this.keys, settings: this.settings,
      folder: () => this.folder(), log: this.log, fetchImpl });
    this.watcher = new GameWatcher({ folder: () => this.folder(), gameRunning, log: this.log });
    this.afterKill = new AfterKill({ log: this.log, lookUp: (kill, players) => this.lookUpKill(kill, players),
      grace: () => this.settings.get("killGraceMinutes") * 60 * 1000 });
    this.launcher = new GameLauncher({ folder: () => this.folder(), log: this.log });
    this.bluePosts = new BluePosts({ file: path.join(dataDir, "blue-posts.json"), log: this.log, fetchImpl });
    this.bluePictures = new BluePictures({ file: path.join(dataDir, "blue-pictures.json"), decoder: pictureDecoder,
      log: this.log, fetchImpl });
    this.blueDelivery = null;
    this.blueDelivering = Promise.resolve();
    this.listen();
  }

  listen() {
    this.log.on("entry", () => this.changed());
    this.warcraftLogs.on("changed", () => this.changedSoon());
    this.warcraftLogs.on("kill-found", found => this.emit("kill-found", found));
    this.watcher.on("changed", () => this.changedSoon());
    this.watcher.on("game-started", () => this.gameStarted());
    this.watcher.on("kill", kill => {
      this.afterKill.add(kill);
      this.changedSoon();
    });
    this.bluePosts.on("changed", () => {
      this.deliverBluePosts();
      this.changedSoon();
    });
    this.bluePosts.on("new-posts", posts => {
      this.blueDelivering.then(() => this.reportBluePosts(posts));
      this.emit("blue-posts", posts);
    });
  }

  /**
   * Saved state from an older version of the app keeps its run history, but its characters are read again, because
   * older versions kept less about each recipe.
   *
   * @param {object} saved
   * @returns {object}
   */
  static upgrade(saved) {
    if (saved.version === Companion.STATE_VERSION) return saved;
    return { version: Companion.STATE_VERSION, roster: null, chars: {}, recipes: {},
      lastRun: saved.lastRun || null, lastGood: saved.lastGood || null };
  }

  async start() {
    await this.prefillKeys();
    this.adoptOldLogs();
    this.findWowFolder();
    this.timer = setInterval(() => this.syncIfDue(), Companion.TICK_MS);
    setTimeout(() => this.syncIfDue(), Companion.FIRST_SYNC_DELAY_MS);
    if (this.settings.get("watchGame")) this.watcher.start();
    this.deliverBluePosts();
    this.bluePosts.start();
  }

  /**
   * Writes the latest blue posts into the addon's Data/BluePosts.lua, which the addon reads at login or /reload and
   * announces with its "New Blue Post!" popup, and their pictures into Data/BluePosts as textures. Deliveries run one
   * at a time, in order. The file is rewritten only when a post arrives or is read here, or a picture changes.
   *
   * @returns {Promise<void>} when this delivery is done
   */
  deliverBluePosts() {
    this.blueDelivering = this.blueDelivering.then(() => this.writeBluePosts());
    return this.blueDelivering;
  }

  async writeBluePosts() {
    if (!this.settings.get("blueToAddon")) {
      this.blueDelivery = { reason: "off", at: null };
      return;
    }
    const folder = this.folder();
    const file = folder.inspect().addonFound ? new BluePostsFile(folder.bluePostsFile) : null;
    if (!file || !file.exists()) {
      this.blueDelivery = { reason: "missing", at: null };
      return;
    }
    try {
      const posts = this.bluePosts.forAddon();
      const pictures = await this.bluePictures.sync(folder.bluePicturesDir, BluePostsFile.pictureUrls(posts));
      this.blueDelivery = file.write({ posts, pictures });
      this.changedSoon();
    } catch (error) {
      if (!this.blueDelivery || this.blueDelivery.reason !== "failed") {
        this.log.warn(`Couldn't send the blue posts to the addon: ${error.message}`);
      }
      this.blueDelivery = { reason: "failed", at: null, error: error.message };
    }
  }

  /**
   * @param {object[]} posts new blue posts, already in the addon's file when it takes them
   */
  reportBluePosts(posts) {
    const reason = this.blueDelivery && this.blueDelivery.reason;
    const which = posts.length === 1 ? "the new blue post" : `${posts.length} new blue posts`;
    const them = posts.length === 1 ? "it" : "them";
    if (reason === "written") this.log.info(`Sent ${which} to the addon. It shows ${them} at your next login or /reload.`);
    if (reason === "missing") {
      this.log.warn("Your addon version can't take blue posts yet. They'll be sent once the addon is updated.");
    }
  }

  stop() {
    clearInterval(this.timer);
    this.watcher.stop();
    this.afterKill.cancel();
    this.bluePosts.stop();
  }

  async prefillKeys() {
    if (!this.prefillDir) return;
    for (const [service, name] of Object.entries(Companion.SERVICES)) {
      if (await this.keys.prefill(service, path.join(this.prefillDir, `${service}.json`))) {
        this.log.info(`${name} API keys filled in from your saved key file.`);
      }
    }
  }

  /**
   * Takes over the reports and raiders the old wcl-sync.js script found, the first time the app runs.
   */
  adoptOldLogs() {
    if (!this.prefillDir) return;
    const taken = this.logsState.adopt(path.join(this.prefillDir, "wcl-state.json"));
    if (taken) {
      this.log.info(`Took over ${taken.reports} Warcraft Logs reports and ${taken.characters} raiders ` +
        "from the old sync script.");
    }
  }

  findWowFolder() {
    if (this.settings.get("wowFolder")) return;
    const found = WowFolder.detect();
    if (found) {
      this.settings.update({ wowFolder: found });
      this.log.info(`Found WoW Forever in ${found}.`);
      return;
    }
    this.log.warn("Couldn't find WoW Forever with the Crusade addon. Choose its folder in Settings.");
  }

  /**
   * @returns {WowFolder}
   */
  folder() {
    return new WowFolder(this.settings.get("wowFolder"));
  }

  /**
   * @returns {string|null} why an Armory sync can't run yet, or null when it can
   */
  blocker() {
    if (!this.keys.has("battlenet")) return "Add your Battle.net API keys on the API Keys page.";
    if (!this.folder().inspect().addonFound) return "Choose your WoW Forever folder in Settings.";
    return null;
  }

  /**
   * @returns {string[]} everything still to set up, for the notice at the top of the window
   */
  blockers() {
    const list = [];
    if (!this.folder().inspect().addonFound) list.push("Choose your WoW Forever folder in Settings.");
    if (!this.keys.has("battlenet")) list.push("Add your Battle.net API keys on the API Keys page.");
    const logs = this.warcraftLogs.blocker();
    if (logs && !list.includes(logs)) list.push(logs);
    return list;
  }

  /**
   * The game started: a quick Warcraft Logs sync, so the raid logs are fresh at login. Not again within 10 minutes
   * of the last one.
   */
  gameStarted() {
    if (this.warcraftLogs.blocker()) return;
    if (this.warcraftLogs.syncedRecently()) {
      this.log.info("Warcraft Logs synced less than 10 minutes ago, so not again.");
      return;
    }
    this.warcraftLogs.run(SyncPlan.quick("the game started"));
  }

  /**
   * @param {{encounter: number, boss: string, seen: number}} kill
   * @param {string[]} players everyone seen in the raid's kills
   * @returns {Promise<"found"|"missing"|"failed">}
   */
  async lookUpKill(kill, players) {
    const outcome = await this.warcraftLogs.run(SyncPlan.afterKill(kill, players));
    this.changedSoon();
    if (!outcome.ok) return "failed";
    return outcome.kill && outcome.kill.found ? "found" : "missing";
  }

  /**
   * A full Warcraft Logs search, rankings included.
   */
  syncLogs() {
    if (!this.warcraftLogs.has("full")) this.warcraftLogs.run(SyncPlan.full());
  }

  /**
   * Adds a report someone shared. It's kept for later syncs.
   *
   * @param {string} text a report link or code
   * @returns {Promise<{ok: boolean, error?: string, message?: string}>}
   */
  async addReport(text) {
    const code = ReportLink.code(text);
    if (!code) return { ok: false, error: "That isn't a Warcraft Logs report link." };
    const known = (this.logsState.reports[code] || {}).report;
    if (known) return { ok: true, message: `Already in the list: "${known.title}" by ${known.by}.` };
    const blocked = this.warcraftLogs.blocker();
    if (blocked) return { ok: false, error: blocked };
    const outcome = await this.warcraftLogs.run(SyncPlan.add([code]));
    if (!outcome.ok) return { ok: false, error: outcome.error };
    const problem = outcome.unreadable.find(u => u.code === code);
    if (problem) return { ok: false, error: `Warcraft Logs couldn't open that report: ${problem.error}` };
    const added = (this.logsState.reports[code] || {}).report;
    if (!added) return { ok: false, error: "That report has no raid boss pulls of 10 or more players." };
    return { ok: true, message: `Added "${added.title}" by ${added.by}.` };
  }

  /**
   * @returns {Promise<string>} see GameLauncher.play
   */
  play() {
    return this.launcher.play();
  }

  /**
   * @returns {number|null} when the next automatic sync is due (ms), or null when automatic syncs are off
   */
  nextSyncAt() {
    const hours = this.settings.get("autoSyncHours");
    if (!hours) return null;
    const last = this.state.lastRun;
    if (!last) return Date.now();
    return last.at + (last.ok ? hours * 3600 * 1000 : Companion.RETRY_AFTER_FAILURE_MS);
  }

  syncIfDue() {
    const next = this.nextSyncAt();
    if (next === null || Date.now() < next || this.running || this.blocker()) return;
    this.syncArmory("scheduled");
  }

  /**
   * @param {"manual"|"scheduled"} [reason]
   */
  async syncArmory(reason = "manual") {
    if (this.running) return;
    const blocked = this.blocker();
    if (blocked) {
      this.log.warn(blocked);
      return;
    }
    this.running = true;
    this.progress = { done: 0, total: 0 };
    this.log.info(reason === "manual" ? "Syncing the Armory." : "Automatic Armory sync.");
    const started = Date.now();
    try {
      const client = await this.client();
      const counts = await this.readArmory(client);
      const folder = this.folder();
      const { chars, recipes, unmatched } = await this.export(client, RecipeBook.fromFile(folder.recipesFile));
      const file = new ArmoryFile(folder.armoryFile).write(chars, recipes);
      const seconds = Math.round((Date.now() - started) / 1000);
      this.state.lastRun = { at: Date.now(), ok: true };
      this.state.lastGood = { at: Date.now(), seconds, counts, characters: chars.length, file, unmatched };
      this.reportRun(this.state.lastGood);
    } catch (error) {
      this.state.lastRun = { at: Date.now(), ok: false, error: error.message };
      this.log.error(`Armory sync failed: ${error.message}`);
    } finally {
      this.stateStore.save(this.state);
      this.running = false;
      this.progress = null;
      this.changed();
    }
  }

  /**
   * @returns {Promise<BattleNetClient>}
   */
  async client() {
    return new BattleNetClient({ ...(await this.keys.get("battlenet")), region: this.settings.get("region"),
      fetchImpl: this.fetchImpl });
  }

  /**
   * Matches the saved characters to the addon's recipe list. Recipes whose name doesn't settle it are looked up on
   * Blizzard once, for the item they make.
   *
   * @param {BattleNetClient} client
   * @param {RecipeBook} book
   * @returns {Promise<{chars: object[], recipes: object[], unmatched: object[]}>}
   */
  async export(client, book) {
    this.state.recipes = this.state.recipes || {};
    const details = new RecipeDetails(this.state.recipes);
    const exporter = new ArmoryExport(book, details);
    await details.ensure(client, exporter.idsNeedingDetails(this.state));
    return exporter.build(this.state);
  }

  /**
   * @param {BattleNetClient} client
   * @returns {Promise<object>} the sync's counts
   */
  async readArmory(client) {
    const sync = new ArmorySync({
      client,
      state: this.state,
      guild: this.settings.get("guild"),
      onProgress: (done, total) => {
        this.progress = { done, total };
        this.changedSoon();
      },
    });
    return sync.run();
  }

  /**
   * @param {{seconds: number, counts: object, characters: number, file: object, unmatched: object[]}} run
   */
  reportRun(run) {
    const c = run.counts;
    const failed = c.failed ? `, ${c.failed} couldn't be read` : "";
    this.log.info(`Armory: ${c.members} members, ${c.changed} updated, ${c.unchanged} unchanged${failed} ` +
      `(${run.seconds} s).`);
    if (run.file.reason === "written") this.log.info(`Wrote ${run.characters} crafters to the addon. /reload in game.`);
    if (run.file.reason === "unchanged") this.log.info("No profession changes for the addon.");
    if (run.file.reason === "missing") {
      this.log.warn("Your addon version can't take Armory data yet. It will be sent once the addon is updated.");
    }
    if (run.unmatched.length) {
      this.log.info(`${run.unmatched.length} recipes aren't in the addon's list yet; sent as new recipes.`);
    }
  }

  /**
   * @param {string} service
   * @param {{clientId: string, clientSecret: string}} keys
   * @returns {Promise<{ok: boolean, error?: string}>} saved only when Battle.net accepts them
   */
  async saveKeys(service, keys) {
    const name = Companion.SERVICES[service];
    if (!name) return { ok: false, error: "Unknown service." };
    const clientId = (keys.clientId || "").trim();
    const clientSecret = (keys.clientSecret || "").trim();
    if (!clientId || !clientSecret) return { ok: false, error: "Enter both the client ID and the client secret." };
    try {
      await this.keyClient(service, { clientId, clientSecret }).token();
    } catch (error) {
      return { ok: false, error: error.message };
    }
    await this.keys.set(service, { clientId, clientSecret });
    this.log.info(`${name} API keys saved.`);
    this.changed();
    return { ok: true };
  }

  /**
   * @param {string} service
   * @param {{clientId: string, clientSecret: string}} keys
   * @returns {BattleNetClient|WarcraftLogsClient} a client to test the keys with
   */
  keyClient(service, keys) {
    if (service === "warcraftlogs") return new WarcraftLogsClient({ ...keys, fetchImpl: this.fetchImpl });
    return new BattleNetClient({ ...keys, region: this.settings.get("region"), fetchImpl: this.fetchImpl });
  }

  /**
   * @param {object} patch settings to change; a wowFolder is checked and resolved to its _forever_ folder
   * @returns {{ok: boolean, error?: string}}
   */
  updateSettings(patch) {
    const change = { ...patch };
    if ("wowFolder" in change) {
      const root = WowFolder.resolve(change.wowFolder);
      if (!root) return { ok: false, error: "That folder isn't inside a WoW Forever install (_forever_)." };
      change.wowFolder = root;
    }
    this.settings.update(change);
    if ("watchGame" in change) this.watchGame(Boolean(change.watchGame));
    if ("wowFolder" in change || "blueToAddon" in change) this.deliverBluePosts();
    this.changed();
    return { ok: true };
  }

  /**
   * @param {boolean} on
   */
  watchGame(on) {
    if (on) {
      this.watcher.start();
      return;
    }
    this.watcher.stop();
    this.afterKill.cancel();
  }

  /**
   * @returns {object} everything the window shows
   */
  snapshot() {
    return {
      version: this.version,
      folder: this.folder().inspect(),
      blockers: this.blockers(),
      keys: { battlenet: this.keysOf("battlenet"), warcraftlogs: this.keysOf("warcraftlogs") },
      settings: this.settings.all(),
      armory: {
        running: this.running,
        progress: this.progress,
        lastRun: this.state.lastRun,
        lastGood: this.state.lastGood,
        nextAt: this.nextSyncAt(),
        blocker: this.blocker(),
      },
      warcraftLogs: {
        ...this.warcraftLogs.snapshot(),
        game: { ...this.watcher.snapshot(), pending: this.afterKill.pending() },
      },
      bluePosts: { ...this.bluePosts.snapshot(), delivery: this.blueDelivery },
      log: this.log.recent().slice(-100),
    };
  }

  /**
   * @param {string} service
   * @returns {{saved: boolean, clientId: string|null}}
   */
  keysOf(service) {
    const clientId = this.keys.clientIdOf(service);
    return { saved: Boolean(clientId), clientId };
  }

  changed() {
    clearTimeout(this.pendingChange);
    this.pendingChange = null;
    this.emit("changed");
  }

  changedSoon() {
    if (this.pendingChange) return;
    this.pendingChange = setTimeout(() => this.changed(), Companion.PROGRESS_THROTTLE_MS);
  }
}

module.exports = Companion;
