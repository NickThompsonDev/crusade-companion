const Pool = require("./Pool");

/**
 * Blizzard's own description of a recipe (static-forever data): the item it makes and its reagents. It is asked for
 * only for recipes whose name doesn't identify a line of the addon's list, and kept, because it doesn't change.
 */
class RecipeDetails {
  /**
   * @param {object} cache the saved state's recipes: Armory recipe id -> { name, item, reagents }
   */
  constructor(cache) {
    this.cache = cache;
  }

  /**
   * @param {number} id an Armory recipe id
   * @returns {{name: string, item: number, reagents: string}|null}
   */
  get(id) {
    return this.cache[id] || null;
  }

  /**
   * @param {number} id
   * @returns {number} the item the recipe makes, or 0 when it makes none (enchants) or isn't known
   */
  itemOf(id) {
    const held = this.get(id);
    return held ? held.item : 0;
  }

  /**
   * @param {import("./BattleNetClient").BattleNetClient} client
   * @param {number[]} ids recipes to know about; ones already kept aren't asked for again
   * @returns {Promise<number>} how many were looked up
   */
  async ensure(client, ids) {
    const missing = [...new Set(ids)].filter(id => !this.cache[id]);
    await Pool.run(missing, 4, async id => {
      const res = await client.recipe(id);
      if (res.status === 200) this.cache[id] = RecipeDetails.describe(res.body);
    });
    return missing.length;
  }

  /**
   * @param {object} body Blizzard's recipe answer
   * @returns {{name: string, item: number, reagents: string}}
   */
  static describe(body) {
    return {
      name: body.name,
      item: (body.crafted_item && body.crafted_item.id) || 0,
      reagents: (body.reagents || []).map(r => `${r.reagent.id}:${r.quantity}`).join(","),
    };
  }
}

module.exports = RecipeDetails;
