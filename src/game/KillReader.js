/**
 * Finds raid boss kills in combat log lines, with the players seen in each fight. A kill is an ENCOUNTER_END with
 * success 1 and 10 or more players.
 */
class KillReader {
  static MIN_RAID_SIZE = 10;
  static MAX_PLAYERS = 40;
  static PLAYER_NAME = /Player-\d+-[0-9A-F]+,"([^"-]+)/g;

  constructor() {
    this.fight = null;
  }

  /**
   * @param {string[]} lines
   * @param {number} [now] when the lines were read (ms)
   * @returns {{encounter: number, boss: string, players: string[], seen: number}[]}
   */
  read(lines, now = Date.now()) {
    const kills = [];
    for (const line of lines) {
      if (line.includes("ENCOUNTER_START,")) this.begin(line);
      else if (line.includes("ENCOUNTER_END,")) this.end(line, kills, now);
      else if (this.fight && line.includes("Player-")) this.collect(line);
    }
    return kills;
  }

  /**
   * @param {string} line
   */
  begin(line) {
    const found = /ENCOUNTER_START,(\d+),"([^"]*)"/.exec(line);
    this.fight = found ? { encounter: Number(found[1]), players: new Set() } : null;
  }

  /**
   * @param {string} line
   * @param {object[]} kills
   * @param {number} now
   */
  end(line, kills, now) {
    const fight = this.fight;
    this.fight = null;
    const found = /ENCOUNTER_END,(\d+),"([^"]*)",(\d+),(\d+),(\d+)/.exec(line);
    if (!found || found[5] !== "1" || Number(found[4]) < KillReader.MIN_RAID_SIZE) return;
    const players = fight && fight.encounter === Number(found[1]) ? [...fight.players] : [];
    kills.push({ encounter: Number(found[1]), boss: found[2], players, seen: now });
  }

  /**
   * @param {string} line
   */
  collect(line) {
    for (const found of line.matchAll(KillReader.PLAYER_NAME)) {
      if (this.fight.players.size >= KillReader.MAX_PLAYERS) return;
      this.fight.players.add(found[1]);
    }
  }
}

module.exports = KillReader;
