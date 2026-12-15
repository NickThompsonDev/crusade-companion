/**
 * Finds the guild's raid reports: those tagged to the guild, those the boss kill rankings credit to it (many uploaders
 * don't tag the guild, or upload unlisted), those its raiders' character pages list, those someone shared, and those
 * earlier syncs found. Each is kept once, with every way it was found.
 */
class ReportFinder {
  static RAID_ZONES = Object.freeze({ 3001: "Onyxia's Lair", 3002: "Hyjal Summit", 3003: "Barrow Deeps" });
  static LIVE_HOURS = 4;
  static REPORTS_PER_QUERY = 20;
  static LIST_PAGES = 40;
  static LIST_FIELDS = "total has_more_pages data { code title startTime endTime zone { id } owner { id name } }";

  /**
   * @param {object} options
   * @param {import("./WarcraftLogsClient").WarcraftLogsClient} options.client
   * @param {import("./WarcraftLogsState")} options.state
   * @param {import("./SyncPlan")} options.plan
   * @param {number} options.guildId the guild's Warcraft Logs ID
   */
  constructor({ client, state, plan, guildId }) {
    this.client = client;
    this.state = state;
    this.plan = plan;
    this.guildId = guildId;
    this.found = new Map();
    this.encounters = null;
  }

  /**
   * @param {{code: string, endTime: number|null}} listed
   * @param {string} how
   */
  add(listed, how) {
    const known = this.found.get(listed.code);
    if (known) {
      known.how.add(how);
      known.endTime = Math.max(known.endTime || 0, listed.endTime || 0) || null;
      return;
    }
    this.found.set(listed.code, { code: listed.code, endTime: listed.endTime, how: new Set([how]) });
  }

  fromShared() {
    this.plan.added.forEach(code => this.add({ code, endTime: null }, "added"));
  }

  /**
   * Reports earlier syncs kept. They carry no end time, so a report a search finds again with a later end time (a
   * raid logged live) is read again.
   */
  fromMemory() {
    Object.entries(this.state.reports)
      .filter(([, cached]) => cached.report && cached.report.t * 1000 >= this.plan.since)
      .forEach(([code]) => this.add({ code, endTime: null }, "remembered"));
  }

  /**
   * Reports that may still be logged live: those that ended within LIVE_HOURS. Asks each one's end time by its code,
   * which doesn't use the hourly search budget, so a report that grew is read again even when searches are used up.
   */
  async refreshLive() {
    const now = Date.now();
    const live = Object.entries(this.state.reports)
      .filter(([, cached]) => cached.endTime && now - cached.endTime < ReportFinder.LIVE_HOURS * 3600 * 1000)
      .map(([code]) => code);
    for (let i = 0; i < live.length; i += ReportFinder.REPORTS_PER_QUERY) {
      const batch = live.slice(i, i + ReportFinder.REPORTS_PER_QUERY);
      const fields = batch.map((code, n) => `r${n}: report(code: "${code}") { endTime }`).join("\n");
      const data = await this.client.query(`{ reportData { ${fields} } }`);
      batch.forEach((code, n) => {
        const found = data.reportData[`r${n}`];
        if (found) this.add({ code, endTime: found.endTime }, "live");
      });
    }
  }

  async fromGuild() {
    for (let page = 1; page < ReportFinder.LIST_PAGES; page++) {
      const data = await this.client.query(
        `query($page: Int!, $since: Float!) { reportData { reports(guildID: ${Number(this.guildId)}, ` +
        `startTime: $since, limit: 100, page: $page) { ${ReportFinder.LIST_FIELDS} } } }`,
        { page, since: this.plan.since });
      const result = data.reportData.reports;
      result.data.forEach(r => this.add(r, "guild"));
      if (!result.has_more_pages) return;
    }
  }

  /**
   * Reports the boss kill rankings credit to the guild.
   */
  async fromRankings() {
    for (const encounter of (await this.raidEncounters()).keys()) {
      for (let page = 1; page <= this.plan.rankingPages; page++) {
        const data = await this.client.query(
          "query($id: Int!, $page: Int!) { worldData { encounter(id: $id) { fightRankings(page: $page) } } }",
          { id: encounter, page });
        const rankings = data.worldData.encounter.fightRankings || {};
        (rankings.rankings || [])
          .filter(r => r.guild && r.guild.id === this.guildId && r.startTime >= this.plan.since)
          .forEach(r => this.add({ code: r.report.code, endTime: null }, "rankings"));
        if (!rankings.hasMorePages) break;
      }
    }
  }

  /**
   * Reports raiders are in, from their character pages' recent reports.
   *
   * @param {import("./Raiders")} raiders
   */
  async fromRaiders(raiders) {
    (await raiders.recentReports(raiders.pick(this.plan), this.plan.since)).forEach(r => this.add(r, "raider"));
  }

  /**
   * The raids' bosses. Warcraft Logs calls all of Forever's raid zone "Onyxia", so each boss gets the raid's name as
   * the game shows it.
   *
   * @returns {Promise<Map<number, string>>} encounter id -> raid name
   */
  async raidEncounters() {
    if (this.encounters) return this.encounters;
    const zones = Object.keys(ReportFinder.RAID_ZONES).map(id => `z${id}: zone(id: ${id}) { id encounters { id } }`);
    const data = await this.client.query(`{ worldData { ${zones.join("\n")} } }`);
    this.encounters = new Map();
    Object.values(data.worldData).filter(Boolean).forEach(zone => {
      zone.encounters.forEach(e => this.encounters.set(e.id, ReportFinder.RAID_ZONES[zone.id]));
    });
    return this.encounters;
  }
}

module.exports = ReportFinder;
