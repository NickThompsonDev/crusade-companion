/**
 * Loot from the gear people wear. Combat logs don't record loot, but they record every player's gear at each pull: an
 * epic someone wears for the first time after a boss kill is taken as loot from that boss. Only Forever's own items
 * (IDs from 200000) at the raids' item level (65) count, so Darkmoon Cards and lower epics people swap in aren't
 * taken for loot.
 */
class GearLoot {
  static MIN_QUALITY = 4;
  static MIN_ITEM_LEVEL = 65;
  static FOREVER_ITEM_IDS = 200000;
  static PAGES = 50;
  static QUERY = `query($code: String!, $fights: [Int]!, $start: Float) {
  reportData { report(code: $code) {
    events(dataType: CombatantInfo, fightIDs: $fights, startTime: $start, limit: 10000) { data nextPageTimestamp }
  } }
}`;

  /**
   * @param {import("./WarcraftLogsClient").WarcraftLogsClient} client
   */
  constructor(client) {
    this.client = client;
  }

  /**
   * @param {{id: number, quality: number, itemLevel: number}} item
   * @returns {boolean} whether it could be raid loot
   */
  static isRaidLoot(item) {
    return item.quality >= GearLoot.MIN_QUALITY && item.itemLevel >= GearLoot.MIN_ITEM_LEVEL &&
      item.id >= GearLoot.FOREVER_ITEM_IDS;
  }

  /**
   * @param {string} code
   * @param {number[]} fightIds
   * @param {object} names actor id -> player name
   * @returns {Promise<Map<number, Map<string, object[]>>>} fight id -> player -> items worn
   */
  async gearByFight(code, fightIds, names) {
    const byFight = new Map();
    let start = null;
    for (let page = 0; page < GearLoot.PAGES; page++) {
      const data = await this.client.query(GearLoot.QUERY, { code, fights: fightIds, start });
      const events = data.reportData.report.events;
      (events.data || []).forEach(e => {
        const name = names[e.sourceID];
        if (!name || !e.gear) return;
        if (!byFight.has(e.fight)) byFight.set(e.fight, new Map());
        byFight.get(e.fight).set(name, e.gear.filter(g => g.id > 0));
      });
      if (!events.nextPageTimestamp) break;
      start = events.nextPageTimestamp;
    }
    return byFight;
  }

  /**
   * Epics each player wears for the first time after a boss kill, as loot from the last boss killed before. A
   * player's gear at their first pull of the report is what they came with.
   *
   * @param {string} code the report
   * @param {object[]} fights its raid pulls, oldest first, with their report fight ids
   * @param {object} names actor id -> player name
   * @returns {Promise<object[]>} { p player, i item id, il item level, k the kill's number in fights (from 1),
   *   s pull first worn }
   */
  async find(code, fights, names) {
    const gear = await this.gearByFight(code, fights.map(f => f.id), names);
    const worn = new Map();
    const loot = [];
    let lastKill = 0;
    fights.forEach((fight, i) => {
      for (const [player, items] of gear.get(fight.id) || []) {
        const before = worn.get(player);
        if (before && lastKill) {
          items
            .filter(g => !before.has(g.id) && GearLoot.isRaidLoot(g))
            .forEach(g => loot.push({ p: player, i: g.id, il: g.itemLevel, k: lastKill, s: fight.s }));
        }
        const set = before || new Set();
        items.forEach(g => set.add(g.id));
        worn.set(player, set);
      }
      if (fight.kill) lastKill = i + 1;
    });
    return loot;
  }
}

module.exports = GearLoot;
