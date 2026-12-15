const Professions = require("./Professions");

/**
 * Turns the saved Armory state into what the addon reads: per character, each profession's skill and the spell ids
 * of the recipes known, matched to the addon's recipe list by name or by the item they make.
 *
 * A recipe the list doesn't have isn't dropped: it goes to the addon as a new recipe, by its Armory recipe id, with
 * Blizzard's details (name, item made, reagents), so the addon can add it.
 */
class ArmoryExport {
  static NO_DETAILS = Object.freeze({ get: () => null, itemOf: () => 0 });

  /**
   * @param {import("./RecipeBook")} book
   * @param {import("./RecipeDetails")|object} [details] Blizzard's recipe details, for recipes the name can't match
   */
  constructor(book, details = ArmoryExport.NO_DETAILS) {
    this.book = book;
    this.details = details;
  }

  /**
   * @param {{chars: object}} state
   * @returns {number[]} Armory recipe ids whose name alone doesn't identify a line of the list
   */
  idsNeedingDetails(state) {
    const ids = new Set();
    for (const held of Object.values(state.chars)) {
      for (const p of held.professions) {
        if (!Professions.codeOf(p.name)) continue;
        for (const recipe of p.recipes) {
          if (this.book.match(p.name, recipe.name).unmatched) ids.add(recipe.id);
        }
      }
    }
    return [...ids];
  }

  /**
   * @param {{chars: object}} state
   * @returns {{chars: object[], recipes: object[], unmatched: object[]}}
   *   chars sorted by key; recipes: the new recipes as { id, code, name, item, reagents } sorted by id;
   *   unmatched: the same recipes for the window, as { profession, name, reason, characters }
   */
  build(state) {
    const found = new Map();
    const chars = [];
    for (const held of Object.values(state.chars)) {
      const professions = this.professionsOf(held, found);
      if (professions.length) chars.push(ArmoryExport.character(held, professions));
    }
    chars.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const fresh = [...found.values()];
    return {
      chars,
      recipes: fresh.map(f => f.recipe).sort((a, b) => a.id - b.id),
      unmatched: fresh.map(f => f.shown).sort((a, b) =>
        a.profession === b.profession ? a.name.localeCompare(b.name) : a.profession.localeCompare(b.profession)),
    };
  }

  /**
   * @param {{name: string, surname: string, modified: string}} held
   * @param {object[]} professions
   */
  static character(held, professions) {
    const display = [held.name, held.surname].filter(Boolean).join(" ");
    return {
      key: display.toLowerCase(),
      name: display,
      scanned: Math.floor(Date.parse(held.modified) / 1000) || 0,
      professions,
    };
  }

  /**
   * @param {{professions: object[]}} held
   * @param {Map<number, object>} found collects the recipes the list doesn't have
   * @returns {{code: string, skill: number, max: number, spells: number[], fresh: number[]}[]} in the addon's
   *   profession order; fresh lists the new recipes known, by Armory recipe id
   */
  professionsOf(held, found) {
    const out = [];
    for (const p of held.professions) {
      const code = Professions.codeOf(p.name);
      if (!code) continue;
      const spells = new Set();
      const fresh = new Set();
      for (const recipe of p.recipes) {
        const match = this.book.match(p.name, recipe.name, this.details.itemOf(recipe.id));
        if (match.spell) spells.add(match.spell);
        if (match.unmatched) {
          fresh.add(recipe.id);
          this.note(found, code, p.name, recipe, match.unmatched);
        }
      }
      out.push({ code, skill: p.skill, max: p.max, spells: ArmoryExport.sorted(spells), fresh: ArmoryExport.sorted(fresh) });
    }
    return out.sort((a, b) => Professions.ORDER.indexOf(a.code) - Professions.ORDER.indexOf(b.code));
  }

  /**
   * @param {Map<number, object>} found
   * @param {string} code
   * @param {string} profession
   * @param {{id: number, name: string}} recipe
   * @param {"missing"|"ambiguous"} reason
   */
  note(found, code, profession, recipe, reason) {
    const entry = found.get(recipe.id);
    if (entry) {
      entry.shown.characters++;
      return;
    }
    const details = this.details.get(recipe.id) || { item: 0, reagents: "" };
    found.set(recipe.id, {
      recipe: { id: recipe.id, code, name: recipe.name, item: details.item, reagents: details.reagents },
      shown: { profession, name: recipe.name, reason, characters: 1 },
    });
  }

  /**
   * @param {Set<number>} ids
   * @returns {number[]}
   */
  static sorted(ids) {
    return [...ids].sort((a, b) => a - b);
  }
}

module.exports = ArmoryExport;
