const { EventEmitter } = require("events");
const path = require("path");
const CombatLogTail = require("./CombatLogTail");
const KillReader = require("./KillReader");

/**
 * Watches WoW Forever while the app runs: notices when the game starts and closes, and reads boss kills from the
 * combat log while it runs. The game writes a combat log in raids when the addon's "Record raids to the combat log"
 * is on. Emits "game-started", "kill" (a raid boss kill) and "changed".
 */
class GameWatcher extends EventEmitter {
  static CHECK_MS = 10 * 1000;

  /**
   * @param {object} options
   * @param {() => import("../WowFolder")} options.folder
   * @param {() => Promise<boolean>} options.gameRunning
   * @param {import("../ActivityLog")} options.log
   */
  constructor({ folder, gameRunning, log }) {
    super();
    this.folder = folder;
    this.gameRunning = gameRunning;
    this.log = log;
    this.timer = null;
    this.checking = false;
    this.checked = false;
    this.running = false;
    this.startedAt = null;
    this.tail = null;
    this.kills = new KillReader();
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.check(), GameWatcher.CHECK_MS);
    this.check();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    this.running = false;
    this.tail = null;
  }

  /**
   * @returns {boolean}
   */
  get watching() {
    return this.timer !== null;
  }

  async check() {
    if (this.checking) return;
    this.checking = true;
    try {
      const running = await this.gameRunning();
      if (running !== this.running) this.changeTo(running);
      this.checked = true;
      if (running) this.readKills();
    } catch (error) {
      this.log.warn(`Couldn't check on the game: ${error.message}`);
    } finally {
      this.checking = false;
    }
  }

  /**
   * @param {boolean} running
   */
  changeTo(running) {
    const already = !this.checked;
    this.checked = true;
    this.running = running;
    this.startedAt = running ? Date.now() : null;
    if (running) this.log.info(already ? "WoW Forever is running." : "WoW Forever started.");
    else this.log.info("WoW Forever closed.");
    this.emit("changed");
    if (running) this.emit("game-started");
  }

  readKills() {
    const dir = this.folder().logsDir;
    if (!dir) return;
    if (!this.tail || this.tail.dir !== dir) this.tail = new CombatLogTail(dir);
    this.kills.read(this.tail.lines()).forEach(kill => this.emit("kill", kill));
  }

  /**
   * @returns {{watching: boolean, gameRunning: boolean, combatLog: {name: string, changed: number}|null}}
   */
  snapshot() {
    const latest = this.running && this.tail ? this.tail.newest() : null;
    const thisSession = latest && latest.changed >= this.startedAt;
    return {
      watching: this.watching,
      gameRunning: this.running,
      combatLog: thisSession ? { name: path.basename(latest.file), changed: latest.changed } : null,
    };
  }
}

module.exports = GameWatcher;
