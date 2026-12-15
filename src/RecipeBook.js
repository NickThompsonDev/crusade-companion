const fs = require("fs");

/**
 * Every recipe the addon knows, read from its Data/Recipes.lua. Each line there is
 * "spell;item made;skill;category;recipe item;sources;detail;name;reagents", grouped by profession.
 * The Armory gives recipes by name and its own recipe id, not by spell id, so a recipe is found by its name within the
 * profession, or failing that by the item it makes.
 */
class RecipeBook {
  static ABILITIES = new Set(["disenchant"]);

  /**
   * @param {Map<string, {byName: Map<string, number[]>, byItem: Map<number, number[]>}>} books by profession name
   */
  constructor(books) {
    this.books = books;
  }

  /**
   * @param {string} file path to Data/Recipes.lua
   * @returns {RecipeBook}
   */
  static fromFile(file) {
    return RecipeBook.parse(fs.readFileSync(file, "utf8"));
  }

  /**
   * @param {string} text the contents of Data/Recipes.lua
   * @returns {RecipeBook}
   */
  static parse(text) {
    const books = new Map();
    const block = /\{\s*"([^"]+)",\s*\{[^}]*\},\s*\[\[([\s\S]*?)\]\]/g;
    for (const [, profession, lines] of text.matchAll(block)) {
      books.set(profession, RecipeBook.readLines(lines));
    }
    return new RecipeBook(books);
  }

  /**
   * @param {string} lines one profession's block of recipe lines
   * @returns {{byName: Map<string, number[]>, byItem: Map<number, number[]>}}
   */
  static readLines(lines) {
    const byName = new Map();
    const byItem = new Map();
    for (const line of lines.split(/\r?\n/).filter(Boolean)) {
      const fields = line.split(";");
      const spell = Number(fields[0]);
      const item = Number(fields[1]) || 0;
      RecipeBook.add(byName, RecipeBook.normalize(fields[7] || ""), spell);
      if (item) RecipeBook.add(byItem, item, spell);
    }
    return { byName, byItem };
  }

  /**
   * @param {Map} map
   * @param {string|number} key
   * @param {number} spell
   */
  static add(map, key, spell) {
    const spells = map.get(key) || [];
    spells.push(spell);
    map.set(key, spells);
  }

  /**
   * @param {string} name a recipe or profession name
   * @returns {string} the name as compared: lowercase, straight apostrophes, single spaces
   */
  static normalize(name) {
    return name.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
  }

  /**
   * @returns {number} how many professions the book has
   */
  get size() {
    return this.books.size;
  }

  /**
   * @param {string} profession the profession's English name
   * @param {string} recipeName the recipe's name as the Armory gives it
   * @param {number} [item] the item the recipe makes, when known, for names the list lacks or has twice
   * @returns {{spell: number}|{skip: true}|{unmatched: "missing"|"ambiguous"}} the spell id; skip for abilities
   *   the Armory lists among the recipes (the skill itself, such as "Mining", and "Disenchant"); or why it can't
   *   be matched
   */
  match(profession, recipeName, item = 0) {
    const name = RecipeBook.normalize(recipeName);
    if (name === RecipeBook.normalize(profession) || RecipeBook.ABILITIES.has(name)) return { skip: true };
    const book = this.books.get(profession);
    if (!book) return { unmatched: "missing" };
    const named = book.byName.get(name);
    if (named && named.length === 1) return { spell: named[0] };
    const made = item ? book.byItem.get(item) : null;
    if (made && made.length === 1) return { spell: made[0] };
    return { unmatched: named ? "ambiguous" : "missing" };
  }
}

module.exports = RecipeBook;
