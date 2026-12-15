const Pool = require("./Pool");

/**
 * Brings every guild member's professions from Blizzard's Armory into the app's saved state.
 *
 * The roster comes first: it lists every member, with or without the addon. Each member's professions are then read
 * with the Last-Modified of the copy already held, so a character whose Armory data hasn't changed answers
 * "not modified" and costs nothing to process. The Armory updates a character when they log out.
 * Recipes are kept as the Armory gives them (its recipe id and name, not spell ids), so a newer recipe list can match
 * them again without asking Blizzard.
 */
class ArmorySync {
  static MIN_LEVEL = 10;

  /**
   * @param {object} options
   * @param {import("./BattleNetClient").BattleNetClient} options.client
   * @param {object} options.state the saved state, changed in place: { roster, chars }
   * @param {string} options.guild the guild's slug, e.g. "crusade"
   * @param {number} [options.concurrency] how many characters are read at once
   * @param {(done: number, total: number) => void} [options.onProgress]
   */
  constructor({ client, state, guild, concurrency = 8, onProgress = () => {} }) {
    this.client = client;
    this.state = state;
    this.guild = guild;
    this.concurrency = concurrency;
    this.onProgress = onProgress;
  }

  /**
   * @returns {Promise<{members: number, read: number, changed: number, unchanged: number, missing: number,
   *   failed: number}>}
   */
  async run() {
    await this.readRoster();
    const members = this.state.roster.members.filter(m => m.level >= ArmorySync.MIN_LEVEL);
    const counts = { members: this.state.roster.members.length, read: members.length, changed: 0, unchanged: 0,
      missing: 0, failed: 0 };
    let done = 0;
    await Pool.run(members, this.concurrency, async member => {
      counts[await this.readMember(member)]++;
      this.onProgress(++done, members.length);
    });
    this.forgetFormerMembers();
    return counts;
  }

  async readRoster() {
    const held = this.state.roster;
    const res = await this.client.roster(this.guild, held && held.modified);
    if (res.status === 304 && held) return;
    if (res.status !== 200) throw new Error(`Blizzard didn't return the guild roster (${res.status}).`);
    this.state.roster = { modified: res.modified, members: res.body.members.map(ArmorySync.member) };
  }

  /**
   * @param {object} entry one of the roster's members
   * @returns {{slug: string, name: string, surname: string, level: number}}
   */
  static member(entry) {
    const c = entry.character;
    return { slug: c.slug, name: c.name, surname: c.surname || "", level: c.level || 0 };
  }

  /**
   * @param {{slug: string, name: string, surname: string}} member
   * @returns {Promise<"changed"|"unchanged"|"missing"|"failed">}
   */
  async readMember(member) {
    const held = this.state.chars[member.slug];
    let res;
    try {
      res = await this.client.professions(member.slug, held && held.modified);
    } catch {
      return "failed";
    }
    if (res.status === 304 && held) return "unchanged";
    if (res.status === 404) {
      delete this.state.chars[member.slug];
      return "missing";
    }
    if (res.status !== 200) return "failed";
    this.state.chars[member.slug] = {
      name: member.name,
      surname: member.surname,
      modified: res.modified,
      professions: ArmorySync.professions(res.body),
    };
    return "changed";
  }

  /**
   * @param {object} body the Armory's professions answer
   * @returns {{name: string, skill: number, max: number, recipes: {id: number, name: string}[]}[]}
   */
  static professions(body) {
    const all = [...(body.primaries || []), ...(body.secondaries || [])];
    return all.map(p => {
      const tiers = p.tiers || [];
      return {
        name: p.profession.name,
        skill: Math.max(0, ...tiers.map(t => t.skill_points || 0)),
        max: Math.max(0, ...tiers.map(t => t.max_skill_points || 0)),
        recipes: tiers.flatMap(t => (t.known_recipes || []).map(r => ({ id: r.id, name: r.name }))),
      };
    });
  }

  forgetFormerMembers() {
    const current = new Set(this.state.roster.members.map(m => m.slug));
    for (const slug of Object.keys(this.state.chars)) {
      if (!current.has(slug)) delete this.state.chars[slug];
    }
  }
}

module.exports = ArmorySync;
