const fs = require("fs");

/**
 * The addon's Data/Armory.lua, which the app fills in. The addon ships it empty and lists it in its .toc, so the app
 * only writes to a file that's already there: an addon too old to read Armory data is left alone.
 * The file is rewritten only when the data changes, and "at" is the time of that change, always higher than the last,
 * so the addon shares each version once. CG.ArmoryData is always a table: the addon checks it exists to tell that
 * the file was loaded.
 */
class ArmoryFile {
  static VERSION = 1;

  static HEADER = [
    "-- Crusade Guild Hub: guild members' professions from Blizzard's Armory, written by Crusade Companion.",
    "-- Don't edit it: the app rewrites it when the Armory changes, and the addon shares it on /reload.",
    "-- chars: full name in lowercase -> n display name, sc when the Armory last updated them (unix seconds), and per",
    "-- profession code { skill, max skill, \"spell ids of the recipes known\", \"Armory ids of new recipes known\" }",
    "-- (spells from Data/Recipes.lua; the fourth string is left out when there are none).",
    "-- recipes: recipes Data/Recipes.lua doesn't have yet, by Armory recipe id ->",
    "-- { profession code, name, item made (0 for none), \"reagent item:count,...\" }, from Blizzard's recipe data.",
  ];

  /**
   * @param {string} file the path to Data/Armory.lua in the addon folder
   */
  constructor(file) {
    this.file = file;
  }

  /**
   * @returns {boolean} whether the addon has the file, i.e. can read Armory data
   */
  exists() {
    return fs.existsSync(this.file);
  }

  /**
   * @param {object[]} chars from ArmoryExport.build
   * @param {object[]} [recipes] the new recipes, from ArmoryExport.build
   * @param {number} [now] unix seconds
   * @returns {{written: boolean, reason: "missing"|"unchanged"|"written", at: number|null}}
   */
  write(chars, recipes = [], now = Math.floor(Date.now() / 1000)) {
    if (!this.exists()) return { written: false, reason: "missing", at: null };
    const current = fs.readFileSync(this.file, "utf8");
    const previousAt = ArmoryFile.atOf(current);
    if (previousAt && ArmoryFile.render(chars, recipes, previousAt) === current) {
      return { written: false, reason: "unchanged", at: previousAt };
    }
    const at = Math.max(now, (previousAt || 0) + 1);
    const temp = `${this.file}.tmp`;
    fs.writeFileSync(temp, ArmoryFile.render(chars, recipes, at));
    fs.renameSync(temp, this.file);
    return { written: true, reason: "written", at };
  }

  /**
   * @param {string} text the file's contents
   * @returns {number|null} its "at", or null when it has none (the empty file the addon ships)
   */
  static atOf(text) {
    const m = /^\s*at = (\d+),$/m.exec(text);
    return m ? Number(m[1]) : null;
  }

  /**
   * @param {object[]} chars
   * @param {object[]} recipes
   * @param {number} at
   * @returns {string} the whole file
   */
  static render(chars, recipes, at) {
    const lines = [...ArmoryFile.HEADER, "local _, CG = ...", "CG.ArmoryData = {", `  v = ${ArmoryFile.VERSION},`,
      `  at = ${at},`, "  chars = {"];
    for (const c of chars) lines.push(...ArmoryFile.renderCharacter(c));
    lines.push("  },");
    if (recipes.length) {
      lines.push("  recipes = {");
      for (const r of recipes) lines.push(ArmoryFile.renderRecipe(r));
      lines.push("  },");
    }
    lines.push("}", "");
    return lines.join("\n");
  }

  /**
   * @param {{key: string, name: string, scanned: number, professions: object[]}} c
   * @returns {string[]}
   */
  static renderCharacter(c) {
    const lines = [`    [${ArmoryFile.quote(c.key)}] = { n = ${ArmoryFile.quote(c.name)}, sc = ${c.scanned},`];
    for (const p of c.professions) {
      const fresh = p.fresh && p.fresh.length ? `, "${p.fresh.join(",")}"` : "";
      lines.push(`      ${p.code} = { ${p.skill}, ${p.max}, "${p.spells.join(",")}"${fresh} },`);
    }
    lines.push("    },");
    return lines;
  }

  /**
   * @param {{id: number, code: string, name: string, item: number, reagents: string}} r
   * @returns {string}
   */
  static renderRecipe(r) {
    return `    [${r.id}] = { "${r.code}", ${ArmoryFile.quote(r.name)}, ${r.item || 0}, ${ArmoryFile.quote(r.reagents || "")} },`;
  }

  /**
   * @param {string} text
   * @returns {string} a Lua string literal
   */
  static quote(text) {
    return `"${text.replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/\r/g, "\\r").replace(/\n/g, "\\n")}"`;
  }
}

module.exports = ArmoryFile;
