/**
 * The professions the addon shares, by the two-letter codes its recipe records use (Modules/Recipes.lua, Recipes.CODE).
 */
class Professions {
  static CODES = Object.freeze({
    Alchemy: "al",
    Blacksmithing: "bs",
    Enchanting: "en",
    Engineering: "eg",
    Leatherworking: "lw",
    Tailoring: "ta",
    Cooking: "co",
    "First Aid": "fa",
    Fishing: "fi",
    Herbalism: "he",
    Mining: "mi",
    Skinning: "sk",
  });

  static ORDER = Object.freeze(Object.values(Professions.CODES));

  /**
   * @param {string} name the profession's English name, as the Armory gives it
   * @returns {string|null} the addon's code, or null for a profession the addon doesn't track
   */
  static codeOf(name) {
    return Professions.CODES[name] || null;
  }
}

module.exports = Professions;
