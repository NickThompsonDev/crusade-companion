const { EventEmitter } = require("events");

/**
 * Keeps the installed app up to date from its GitHub releases. It checks shortly after the app starts and every few
 * hours, downloads a newer version in the background, and installs it when the person restarts the app or quits it
 * from the tray. A copy run from the source folder (npm start) never updates itself.
 */
class AppUpdates extends EventEmitter {
  static FIRST_CHECK_MS = 30 * 1000;
  static CHECK_MS = 4 * 60 * 60 * 1000;
  static BUSY = Object.freeze(["checking", "downloading", "ready"]);

  /**
   * @param {object} options
   * @param {object} options.updater electron-updater's autoUpdater, or a stand-in with the same events
   * @param {boolean} options.installed false when run from the source folder
   * @param {string} options.version the version that is running
   * @param {{info: Function, warn: Function}} options.log
   * @param {() => number} [options.now]
   */
  constructor({ updater, installed, version, log, now = Date.now }) {
    super();
    this.updater = updater;
    this.installed = installed;
    this.version = version;
    this.log = log;
    this.now = now;
    this.state = installed ? "waiting" : "source";
    this.next = null;
    this.percent = 0;
    this.checkedAt = null;
    this.error = null;
    this.failing = false;
    this.timers = [];
    if (installed) this.listen();
  }

  listen() {
    this.updater.autoDownload = true;
    this.updater.autoInstallOnAppQuit = true;
    this.updater.logger = null;
    this.updater.on("checking-for-update", () => this.set("checking"));
    this.updater.on("update-not-available", () => this.upToDate());
    this.updater.on("update-available", info => this.found(info));
    this.updater.on("download-progress", progress => this.progress(progress));
    this.updater.on("update-downloaded", info => this.downloaded(info));
    this.updater.on("error", error => this.failed(error));
  }

  start() {
    if (!this.installed) return;
    const first = setTimeout(() => this.check(), AppUpdates.FIRST_CHECK_MS);
    const every = setInterval(() => this.check(), AppUpdates.CHECK_MS);
    [first, every].forEach(timer => timer.unref && timer.unref());
    this.timers.push(first, every);
  }

  stop() {
    this.timers.forEach(timer => clearTimeout(timer));
    this.timers = [];
  }

  /**
   * @returns {Promise<object>} the snapshot once the check has finished (a download carries on after it)
   */
  async check() {
    if (!this.installed || AppUpdates.BUSY.includes(this.state)) return this.snapshot();
    try {
      await this.updater.checkForUpdates();
    } catch (error) {
      this.failed(error);
    }
    return this.snapshot();
  }

  /**
   * Quits the app, installs the downloaded version without asking anything, and starts the app again.
   *
   * @returns {boolean} false when no new version is ready yet
   */
  install() {
    if (this.state !== "ready") return false;
    this.updater.quitAndInstall(true, true);
    return true;
  }

  /**
   * @returns {{state: string, version: string, next: string|null, percent: number, checkedAt: number|null,
   *   error: string|null}}
   */
  snapshot() {
    const { state, version, next, percent, checkedAt, error } = this;
    return { state, version, next, percent, checkedAt, error };
  }

  /**
   * @param {string} state
   */
  set(state) {
    this.state = state;
    this.emit("changed");
  }

  upToDate() {
    this.checkedAt = this.now();
    this.error = null;
    this.failing = false;
    this.next = null;
    this.set("current");
  }

  /**
   * @param {{version: string}} info
   */
  found(info) {
    this.next = info.version;
    this.percent = 0;
    this.error = null;
    this.failing = false;
    this.log.info(`Downloading Crusade Companion ${info.version}...`);
    this.set("downloading");
  }

  /**
   * @param {{percent: number}} progress
   */
  progress(progress) {
    const percent = Math.floor(Number(progress.percent) || 0);
    if (percent === this.percent) return;
    this.percent = percent;
    this.emit("changed");
  }

  /**
   * @param {{version: string}} info
   */
  downloaded(info) {
    this.next = info.version;
    this.percent = 100;
    this.checkedAt = this.now();
    this.log.info(`Crusade Companion ${info.version} is ready. It installs when you restart the app or quit it from the tray.`);
    this.set("ready");
    this.emit("ready", info.version);
  }

  /**
   * Logs the first failure in a row only, so a PC that's offline for a day doesn't fill the log.
   *
   * @param {Error|string} error
   */
  failed(error) {
    const message = AppUpdates.describe(error);
    if (!this.failing) this.log.warn(`Couldn't check for app updates (${message}). Trying again later.`);
    this.failing = true;
    this.error = message;
    this.checkedAt = this.now();
    this.set("failed");
  }

  /**
   * @param {Error|string} error
   * @returns {string} the first line of the message, kept short
   */
  static describe(error) {
    const text = String((error && error.message) || error || "unknown error").split("\n")[0].trim();
    return text.length > 160 ? `${text.slice(0, 157)}...` : text;
  }
}

module.exports = AppUpdates;
