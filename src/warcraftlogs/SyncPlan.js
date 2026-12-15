/**
 * What one Warcraft Logs sync searches. A full search also reads the boss kill rankings, which find untagged and
 * unlisted reports but cost the most of the hourly search budget. A quick sync reads only the busiest raiders'
 * recent reports. After a boss kill, it reads the recent reports of a few of that raid's players.
 */
class SyncPlan {
  static SINCE = Date.parse("2026-12-01T00:00:00Z");
  static FULL_RAIDERS = 80;
  static QUICK_RAIDERS = 30;
  static RANKING_PAGES = 6;

  /**
   * @param {object} options
   * @param {"full"|"quick"|"kill"|"add"} options.kind
   * @param {string} options.why for the activity log
   * @param {boolean} [options.rankings]
   * @param {number} [options.raiders] how many of the busiest raiders' recent reports to read
   * @param {{encounter: number, at: number, boss: string}|null} [options.kill] the kill to look for (at in seconds)
   * @param {string[]} [options.players] the kill's raid
   * @param {string[]} [options.added] report codes someone shared
   */
  constructor({ kind, why, rankings = false, raiders = SyncPlan.QUICK_RAIDERS, kill = null, players = [], added = [] }) {
    this.kind = kind;
    this.why = why;
    this.rankings = rankings;
    this.raiders = raiders;
    this.kill = kill;
    this.players = players;
    this.added = added;
    this.since = SyncPlan.SINCE;
    this.rankingPages = SyncPlan.RANKING_PAGES;
  }

  /**
   * @returns {SyncPlan}
   */
  static full() {
    return new SyncPlan({ kind: "full", why: "full search", rankings: true, raiders: SyncPlan.FULL_RAIDERS });
  }

  /**
   * @param {string} why
   * @returns {SyncPlan}
   */
  static quick(why) {
    return new SyncPlan({ kind: "quick", why });
  }

  /**
   * @param {{encounter: number, boss: string, seen: number}} kill as the combat log showed it (seen in ms)
   * @param {string[]} players
   * @returns {SyncPlan}
   */
  static afterKill(kill, players) {
    return new SyncPlan({ kind: "kill", why: `after the ${kill.boss} kill`, players,
      kill: { encounter: kill.encounter, at: Math.round(kill.seen / 1000), boss: kill.boss } });
  }

  /**
   * @param {string[]} codes
   * @returns {SyncPlan}
   */
  static add(codes) {
    return new SyncPlan({ kind: "add", why: `adding ${codes.join(", ")}`, added: codes });
  }
}

module.exports = SyncPlan;
