const { EventEmitter } = require("events");
const SyncPlan = require("./SyncPlan");
const WarcraftLogsFile = require("./WarcraftLogsFile");
const WarcraftLogsSync = require("./WarcraftLogsSync");
const { WarcraftLogsClient } = require("./WarcraftLogsClient");

/**
 * The app's Warcraft Logs side: runs syncs one at a time, keeps what they learned, and tells the activity log and the
 * window how they went. Emits "changed" when its snapshot changes and "kill-found" when a sync after a boss kill
 * finds that kill in a report.
 */
class WarcraftLogs extends EventEmitter {
  static RECENT_SYNC_MS = 10 * 60 * 1000;

  /**
   * @param {object} options
   * @param {import("./WarcraftLogsState")} options.state
   * @param {import("../KeyStore")} options.keys
   * @param {import("../Settings")} options.settings
   * @param {() => import("../WowFolder")} options.folder
   * @param {import("../ActivityLog")} options.log
   * @param {typeof fetch} [options.fetchImpl]
   */
  constructor({ state, keys, settings, folder, log, fetchImpl = fetch }) {
    super();
    this.state = state;
    this.keys = keys;
    this.settings = settings;
    this.folder = folder;
    this.log = log;
    this.fetchImpl = fetchImpl;
    this.queue = Promise.resolve();
    this.waiting = [];
    this.current = null;
  }

  /**
   * @returns {string|null} why a sync can't run yet, or null when it can
   */
  blocker() {
    if (!this.keys.has("warcraftlogs")) return "Add your Warcraft Logs API keys on the API Keys page.";
    const folder = this.folder().inspect();
    if (!folder.addonFound) return "Choose your WoW Forever folder in Settings.";
    if (!folder.logsReady) return "Your addon version can't take Warcraft Logs data. Update the addon.";
    return null;
  }

  /**
   * @returns {boolean} whether a sync finished in the last 10 minutes, or one is running or waiting
   */
  syncedRecently() {
    if (this.current || this.waiting.length) return true;
    const last = this.state.lastRun;
    return Boolean(last && last.ok && Date.now() - last.at < WarcraftLogs.RECENT_SYNC_MS);
  }

  /**
   * @param {string} kind see SyncPlan
   * @returns {boolean} whether a sync of this kind is running or waiting
   */
  has(kind) {
    return Boolean(this.current && this.current.kind === kind) || this.waiting.some(plan => plan.kind === kind);
  }

  /**
   * Queues a sync behind any that is running.
   *
   * @param {SyncPlan} plan
   * @returns {Promise<{ok: boolean, error?: string, kill: object|null, unreadable: object[]}>}
   */
  run(plan) {
    this.waiting.push(plan);
    this.emit("changed");
    const job = this.queue.then(() => this.execute(plan));
    this.queue = job.catch(() => null);
    return job;
  }

  /**
   * @param {SyncPlan} plan
   * @returns {Promise<{ok: boolean, error?: string, kill: object|null, unreadable: object[]}>}
   */
  async execute(plan) {
    this.waiting.splice(this.waiting.indexOf(plan), 1);
    const blocked = this.blocker();
    if (blocked) {
      this.log.warn(`Warcraft Logs: ${blocked}`);
      this.emit("changed");
      return { ok: false, error: blocked, kill: null, unreadable: [] };
    }
    this.current = plan;
    this.emit("changed");
    this.log.info(`Warcraft Logs: syncing (${plan.why}).`);
    const started = Date.now();
    try {
      const client = await this.client();
      const result = await new WarcraftLogsSync({ client, state: this.state, plan, guildId: this.settings.get("wclGuild"),
        file: new WarcraftLogsFile(this.folder().warcraftLogsFile) }).run();
      const points = await client.points().catch(() => null);
      this.state.lastRun = { at: Date.now(), ok: true, why: plan.why };
      this.state.lastGood = { at: Date.now(), why: plan.why, seconds: Math.round((Date.now() - started) / 1000),
        reports: result.reports.length, fetched: result.fetched, file: result.file, skipped: result.skipped, points };
      this.report(result, points);
      return { ok: true, kill: result.kill, unreadable: result.unreadable };
    } catch (error) {
      this.state.lastRun = { at: Date.now(), ok: false, why: plan.why, error: error.message };
      this.log.error(`Warcraft Logs sync failed: ${error.message}`);
      return { ok: false, error: error.message, kill: null, unreadable: [] };
    } finally {
      this.state.save();
      this.current = null;
      this.emit("changed");
    }
  }

  /**
   * @returns {Promise<WarcraftLogsClient>}
   */
  async client() {
    return new WarcraftLogsClient({ ...(await this.keys.get("warcraftlogs")), fetchImpl: this.fetchImpl });
  }

  /**
   * @param {object} result
   * @param {{limitPerHour: number, pointsSpentThisHour: number}|null} points
   */
  report(result, points) {
    const used = points ? `, ${Math.round(points.pointsSpentThisHour)} of ${points.limitPerHour} points this hour` : "";
    this.log.info(`Warcraft Logs: ${result.reports.length} raid reports, ${result.fetched} read${used}.`);
    result.skipped.forEach(label => this.log.warn(
      `Skipped searching ${label}: Warcraft Logs' hourly search budget is used up. It resets within the hour.`));
    result.unreadable.forEach(u => this.log.warn(`Warcraft Logs couldn't open report ${u.code}: ${u.error}`));
    if (result.file.reason === "written") this.log.info("Sent the raid reports to the addon. /reload in game.");
    if (result.file.reason === "unchanged") this.log.info("No new raid reports for the addon.");
    if (result.file.reason === "missing") this.log.warn("Your addon version can't take Warcraft Logs data.");
    if (!result.kill) return;
    if (!result.kill.found) {
      this.log.info(`No report has the ${result.kill.boss} kill yet.`);
      return;
    }
    const r = result.kill.report;
    this.log.info(`The ${result.kill.boss} kill is in ${r.code} ("${r.title}" by ${r.by}).`);
    this.emit("kill-found", { boss: result.kill.boss, code: r.code, title: r.title, by: r.by,
      sent: result.file.reason === "written" });
  }

  /**
   * @returns {object} what the window shows
   */
  snapshot() {
    return {
      running: this.current ? this.current.why : null,
      waiting: this.waiting.map(plan => plan.why),
      lastRun: this.state.lastRun,
      lastGood: this.state.lastGood,
      blocker: this.blocker(),
      reports: this.state.summaries(SyncPlan.SINCE),
    };
  }
}

module.exports = WarcraftLogs;
