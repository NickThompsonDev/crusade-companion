/**
 * The guild's raiders as Warcraft Logs knows them. A raider's character page lists every Forever report they're in,
 * tagged to the guild or not, so reading the busiest raiders' recent reports finds raids no other search does. Their
 * character IDs come from the rankings of the guild's kills.
 */
class Raiders {
  static CHARACTERS_PER_QUERY = 25;
  static RECENT_REPORTS = 10;
  static NAMED_RAIDERS = 5;
  static RANKINGS_QUERY = `query($code: String!, $fights: [Int]) {
  reportData { report(code: $code) { rankings(fightIDs: $fights) } }
}`;

  /**
   * @param {object} options
   * @param {import("./WarcraftLogsClient").WarcraftLogsClient} options.client
   * @param {import("./WarcraftLogsState")} options.state
   */
  constructor({ client, state }) {
    this.client = client;
    this.state = state;
  }

  /**
   * Learns the character IDs of everyone ranked in a guild report's kills. Each report is asked once.
   *
   * @param {string} code the report
   * @param {object} report the report as the addon wants it
   */
  async learn(code, report) {
    const cached = this.state.reports[code];
    if (!cached || cached.ranked || !report) return;
    const kills = report.fights.filter(f => f.kill).map(f => f.id);
    if (kills.length) {
      const data = await this.client.query(Raiders.RANKINGS_QUERY, { code, fights: kills });
      this.collect(data, code);
    }
    cached.ranked = true;
  }

  /**
   * @param {*} node part of a rankings answer, searched for its characters lists
   * @param {string} code
   */
  collect(node, code) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node.characters)) {
      node.characters.filter(c => c && c.id && c.name).forEach(c => {
        const known = this.state.characters[c.id] || { name: c.name, reports: [] };
        known.name = c.name;
        if (!known.reports.includes(code)) known.reports.push(code);
        this.state.characters[c.id] = known;
      });
    }
    Object.values(node).forEach(child => this.collect(child, code));
  }

  /**
   * Whose recent reports to read: after a kill, a few of that raid's players Warcraft Logs knows; otherwise, or when
   * it knows none of them, the busiest raiders.
   *
   * @param {import("./SyncPlan")} plan
   * @returns {number[]} character IDs
   */
  pick(plan) {
    const named = this.named(plan.players, Raiders.NAMED_RAIDERS);
    return named.length ? named : this.busiest(plan.raiders);
  }

  /**
   * @param {string[]} names
   * @param {number} limit
   * @returns {number[]} the character IDs of the raiders with these names, those in the most guild reports first
   */
  named(names, limit) {
    const wanted = new Set(names.map(name => name.toLowerCase()));
    return this.ranked()
      .filter(([, known]) => wanted.has(known.name.toLowerCase()))
      .slice(0, limit)
      .map(([id]) => Number(id));
  }

  /**
   * @returns {Array<[string, {name: string, reports: string[]}]>} the raiders, those in the most guild reports first
   */
  ranked() {
    return Object.entries(this.state.characters)
      .sort((a, b) => b[1].reports.length - a[1].reports.length || a[1].name.localeCompare(b[1].name));
  }

  /**
   * @param {number} limit
   * @returns {number[]}
   */
  busiest(limit) {
    return this.ranked().slice(0, limit).map(([id]) => Number(id));
  }

  /**
   * @param {number[]} ids character IDs
   * @param {number} since only reports started from then (ms)
   * @returns {Promise<{code: string, endTime: number}[]>}
   */
  async recentReports(ids, since) {
    const found = [];
    for (let i = 0; i < ids.length; i += Raiders.CHARACTERS_PER_QUERY) {
      const batch = ids.slice(i, i + Raiders.CHARACTERS_PER_QUERY);
      const fields = batch.map((id, n) =>
        `c${n}: character(id: ${Number(id)}) { recentReports(limit: ${Raiders.RECENT_REPORTS}) ` +
        "{ data { code startTime endTime } } }");
      const data = await this.client.query(`{ characterData { ${fields.join("\n")} } }`);
      Object.values(data.characterData).filter(Boolean).forEach(c => (c.recentReports.data || [])
        .filter(r => r.startTime >= since)
        .forEach(r => found.push({ code: r.code, endTime: r.endTime })));
    }
    return found;
  }
}

module.exports = Raiders;
