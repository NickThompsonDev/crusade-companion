const fs = require("fs");
const JsonStore = require("../JsonStore");

/**
 * What earlier syncs learned, kept between runs: every report found (so one found only in the rankings isn't lost
 * when the rankings move on), each one read as the addon wants it, and the guild's raiders as Warcraft Logs knows
 * them (character ID -> name and the guild reports they were ranked in). Also the last run, for the window.
 */
class WarcraftLogsState {
  static CACHE_VERSION = 4;

  /**
   * @param {string} file
   */
  constructor(file) {
    this.file = file;
    this.store = new JsonStore(file, () => ({}));
    this.take(this.store.load());
  }

  /**
   * @param {object} saved
   */
  take(saved) {
    this.characters = saved.characters || {};
    this.reports = saved.reports || {};
    this.lastRun = saved.lastRun || null;
    this.lastGood = saved.lastGood || null;
    if (saved.version !== WarcraftLogsState.CACHE_VERSION) {
      Object.values(this.reports).forEach(cached => {
        cached.stale = true;
      });
    }
  }

  /**
   * Takes over what the old wcl-sync.js script had learned, the first time the app runs. Its file has the same
   * layout.
   *
   * @param {string} oldFile
   * @returns {{reports: number, characters: number}|null} what was taken, or null when there was nothing to take
   */
  adopt(oldFile) {
    if (fs.existsSync(this.file) || !fs.existsSync(oldFile)) return null;
    let saved;
    try {
      saved = JSON.parse(fs.readFileSync(oldFile, "utf8"));
    } catch {
      return null;
    }
    this.take(saved);
    this.save();
    return { reports: Object.keys(this.reports).length, characters: Object.keys(this.characters).length };
  }

  save() {
    this.store.save({ version: WarcraftLogsState.CACHE_VERSION, characters: this.characters, reports: this.reports,
      lastRun: this.lastRun, lastGood: this.lastGood });
  }

  /**
   * @param {number} since only reports started from then (ms)
   * @returns {object[]} the raid reports held, newest first, as the window lists them
   */
  summaries(since) {
    return Object.values(this.reports)
      .map(cached => cached.report)
      .filter(report => report && report.t * 1000 >= since)
      .sort((a, b) => b.t - a.t)
      .map(report => ({
        code: report.code,
        title: report.title,
        by: report.by,
        raids: [...new Set(report.fights.map(f => f.z))],
        t: report.t,
        pulls: report.fights.length,
        kills: report.fights.filter(f => f.kill).length,
        loot: (report.loot || []).length,
      }));
  }
}

module.exports = WarcraftLogsState;
