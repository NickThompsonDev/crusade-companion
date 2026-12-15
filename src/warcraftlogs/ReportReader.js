const GearLoot = require("./GearLoot");

/**
 * Reads a report's raid pulls and the loot seen on its players, as the addon wants them. A report an earlier sync
 * read is read again only when it grew (a raid logged live) or the saved copy is from an older version.
 */
class ReportReader {
  static MIN_RAID_SIZE = 10;
  static QUERY = `query($code: String!) {
  reportData { report(code: $code) {
    code title startTime endTime zone { id name } owner { id name }
    masterData { actors(type: "Player") { id name } }
    fights(killType: Encounters) { id encounterID name kill bossPercentage fightPercentage startTime endTime size friendlyPlayers }
  } }
}`;

  /**
   * @param {object} options
   * @param {import("./WarcraftLogsClient").WarcraftLogsClient} options.client
   * @param {import("./WarcraftLogsState")} options.state
   * @param {Map<number, string>} options.encounters raid boss encounter id -> raid name
   */
  constructor({ client, state, encounters }) {
    this.client = client;
    this.state = state;
    this.encounters = encounters;
    this.gearLoot = new GearLoot(client);
    this.fetched = new Set();
  }

  /**
   * @param {{code: string, endTime: number|null}} listed
   * @returns {Promise<object|null>} the report as the addon wants it, or null when it has no raid pulls
   */
  async read(listed) {
    const cached = this.state.reports[listed.code];
    if (cached && !cached.stale && (!listed.endTime || listed.endTime <= cached.endTime)) return cached.report;
    const data = await this.client.query(ReportReader.QUERY, { code: listed.code });
    const raw = data.reportData.report;
    const names = {};
    raw.masterData.actors.forEach(a => {
      names[a.id] = a.name;
    });
    const report = this.compact(raw, names);
    if (report) report.loot = await this.gearLoot.find(raw.code, report.fights, names);
    this.state.reports[listed.code] = { endTime: raw.endTime, report };
    this.fetched.add(listed.code);
    return report;
  }

  /**
   * Keeps the raid boss pulls of 10 or more players. Each pull's raid comes from its boss, because one report can
   * hold several raids. A pull's players are their numbers in the report's players list.
   *
   * @param {object} raw the report as Warcraft Logs gives it
   * @param {object} names actor id -> player name
   * @returns {object|null}
   */
  compact(raw, names) {
    const players = [];
    const index = {};
    const indexOf = name => {
      if (!index[name]) {
        players.push(name);
        index[name] = players.length;
      }
      return index[name];
    };
    const seconds = ms => Math.round((raw.startTime + ms) / 1000);
    const fights = raw.fights
      .filter(f => this.encounters.has(f.encounterID) && f.size >= ReportReader.MIN_RAID_SIZE &&
        (f.friendlyPlayers || []).length >= ReportReader.MIN_RAID_SIZE)
      .map(f => ({
        id: f.id,
        e: f.encounterID,
        z: this.encounters.get(f.encounterID),
        b: f.name,
        kill: f.kill === true,
        hp: f.kill ? 0 : (f.bossPercentage ?? f.fightPercentage ?? 100),
        s: seconds(f.startTime),
        f: seconds(f.endTime),
        p: (f.friendlyPlayers || []).filter(id => names[id]).map(id => indexOf(names[id])).join(";"),
      }));
    if (!fights.length) return null;
    return {
      code: raw.code,
      title: raw.title,
      by: raw.owner ? raw.owner.name : "",
      z: raw.zone ? raw.zone.name : "",
      t: Math.round(raw.startTime / 1000),
      players,
      fights,
    };
  }
}

module.exports = ReportReader;
