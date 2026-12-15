const Raiders = require("./Raiders");
const ReportFinder = require("./ReportFinder");
const ReportReader = require("./ReportReader");
const { WarcraftLogsError } = require("./WarcraftLogsClient");

/**
 * One Warcraft Logs sync: finds the guild's raid reports as its plan says, reads the new and grown ones, and writes
 * them all into the addon. Searches draw on Warcraft Logs' hourly "database points"; when those are used up, the sync
 * goes on with the reports found other ways and the ones remembered from earlier syncs.
 */
class WarcraftLogsSync {
  static KILL_MATCH_SECONDS = 600;

  /**
   * @param {object} options
   * @param {import("./WarcraftLogsClient").WarcraftLogsClient} options.client
   * @param {import("./WarcraftLogsState")} options.state
   * @param {import("./SyncPlan")} options.plan
   * @param {number} options.guildId
   * @param {import("./WarcraftLogsFile")} options.file
   */
  constructor({ client, state, plan, guildId, file }) {
    this.client = client;
    this.state = state;
    this.plan = plan;
    this.file = file;
    this.finder = new ReportFinder({ client, state, plan, guildId });
    this.raiders = new Raiders({ client, state });
    this.skipped = [];
    this.unreadable = new Map();
  }

  /**
   * @returns {Promise<{reports: object[], fetched: number, file: object, skipped: string[],
   *   unreadable: {code: string, error: string}[], kill: object|null}>} kill is null unless the plan looks for one;
   *   then found says whether a report has it
   */
  async run() {
    this.finder.fromShared();
    this.finder.fromMemory();
    await this.search("reports logged live", () => this.finder.refreshLive());
    await this.search("guild reports", () => this.finder.fromGuild());
    if (this.plan.rankings) await this.search("rankings", () => this.finder.fromRankings());
    const reader = new ReportReader({ client: this.client, state: this.state,
      encounters: await this.finder.raidEncounters() });
    await this.learnRaiders(reader);
    if (this.plan.raiders > 0 || this.plan.players.length) {
      await this.search("raiders' reports", () => this.finder.fromRaiders(this.raiders));
    }
    const reports = await this.readAll(reader);
    return {
      reports,
      fetched: reader.fetched.size,
      file: this.file.write(reports),
      skipped: this.skipped,
      unreadable: [...this.unreadable].map(([code, error]) => ({ code, error })),
      kill: this.plan.kill ? this.findKill(reports) : null,
    };
  }

  /**
   * @param {ReportReader} reader
   */
  async learnRaiders(reader) {
    for (const listed of this.finder.found.values()) {
      const report = await this.read(reader, listed);
      const guildReport = listed.how.has("guild") || listed.how.has("rankings") || listed.how.has("added");
      if (report && guildReport) {
        await this.search(`raiders in ${listed.code}`, () => this.raiders.learn(listed.code, report));
      }
    }
  }

  /**
   * @param {ReportReader} reader
   * @returns {Promise<object[]>} every raid report found, oldest first
   */
  async readAll(reader) {
    const reports = new Map();
    for (const listed of this.finder.found.values()) {
      const report = await this.read(reader, listed);
      if (report && !reports.has(report.code)) reports.set(report.code, report);
    }
    return [...reports.values()].sort((a, b) => a.t - b.t);
  }

  /**
   * Reads one report. A report Warcraft Logs won't open (a wrong code someone shared, or one its owner deleted) keeps
   * the copy an earlier sync read, if any, instead of stopping the sync.
   *
   * @param {ReportReader} reader
   * @param {{code: string, endTime: number|null}} listed
   * @returns {Promise<object|null>}
   */
  async read(reader, listed) {
    const earlier = () => (this.state.reports[listed.code] || {}).report || null;
    if (this.unreadable.has(listed.code)) return earlier();
    try {
      return await reader.read(listed);
    } catch (error) {
      if (error.status !== undefined || error.outOfSearchPoints || !(error instanceof WarcraftLogsError)) throw error;
      this.unreadable.set(listed.code, error.message);
      return earlier();
    }
  }

  /**
   * @param {object[]} reports
   * @returns {{found: boolean, boss: string, report?: object}} whether a report has the kill the plan looks for
   */
  findKill(reports) {
    const kill = this.plan.kill;
    const boss = kill.boss.toLowerCase();
    const report = reports.find(r => r.fights.some(f => f.kill &&
      (f.e === kill.encounter || f.b.toLowerCase() === boss) &&
      Math.abs(f.f - kill.at) <= WarcraftLogsSync.KILL_MATCH_SECONDS));
    return report ? { found: true, boss: kill.boss, report } : { found: false, boss: kill.boss };
  }

  /**
   * @param {string} label what is searched, for the activity log
   * @param {() => Promise<void>} step
   */
  async search(label, step) {
    try {
      await step();
    } catch (error) {
      if (!error.outOfSearchPoints) throw error;
      this.skipped.push(label);
    }
  }
}

module.exports = WarcraftLogsSync;
