const AddonDataFile = require("../AddonDataFile");

/**
 * The addon's Data/WarcraftLogs.lua: the guild's raid reports (oldest first), which the addon adds to each team's
 * raid log on /reload.
 */
class WarcraftLogsFile extends AddonDataFile {
  /**
   * @param {object[]} reports
   * @param {number} taken unix seconds
   * @returns {string} the Lua file
   */
  static render(reports, taken) {
    return [
      `-- Crusade Guild Hub: raid reports from Warcraft Logs, written by Crusade Companion on ${new Date(taken * 1000).toISOString()}.`,
      "-- Don't edit it: the app writes it again after each sync. The addon adds these to each team's raid log on /reload",
      "-- (Modules/WarcraftLogs.lua). players lists each report's raiders; a pull's p is their numbers in that list.",
      "-- loot: epics first worn after a kill (k = the kill's number in fights), taken as that boss's loot.",
      "local _, CG = ...",
      "CG.WarcraftLogsData = {",
      `  taken = ${taken},`,
      "  reports = {",
      ...reports.map(WarcraftLogsFile.report),
      "  },",
      "}",
      "",
    ].join("\n");
  }

  /**
   * @param {object} r
   * @returns {string}
   */
  static report(r) {
    const str = WarcraftLogsFile.str;
    const num = WarcraftLogsFile.num;
    return [
      "    {",
      `      code = ${str(r.code)}, title = ${str(r.title)}, by = ${str(r.by)}, z = ${str(r.z)}, t = ${num(r.t)},`,
      `      players = { ${r.players.map(str).join(", ")} },`,
      "      fights = {",
      r.fights.map(f => `        ${WarcraftLogsFile.fight(f)},`).join("\n"),
      "      },",
      "      loot = {",
      (r.loot || []).map(l => `        ${WarcraftLogsFile.loot(l)},`).join("\n"),
      "      },",
      "    },",
    ].join("\n");
  }

  /**
   * @param {object} f
   * @returns {string}
   */
  static fight(f) {
    const str = WarcraftLogsFile.str;
    const num = WarcraftLogsFile.num;
    return `{ e = ${num(f.e)}, z = ${str(f.z)}, b = ${str(f.b)}, kill = ${f.kill === true}, hp = ${num(f.hp)}, ` +
      `s = ${num(f.s)}, f = ${num(f.f)}, p = ${str(f.p)} }`;
  }

  /**
   * @param {object} l
   * @returns {string}
   */
  static loot(l) {
    const num = WarcraftLogsFile.num;
    return `{ p = ${WarcraftLogsFile.str(l.p)}, i = ${num(l.i)}, il = ${num(l.il)}, k = ${num(l.k)}, s = ${num(l.s)} }`;
  }
}

module.exports = WarcraftLogsFile;
