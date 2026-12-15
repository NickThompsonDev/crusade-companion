const test = require("node:test");
const assert = require("node:assert/strict");
const RecipeBook = require("../src/RecipeBook");
const RecipeDetails = require("../src/RecipeDetails");
const ArmoryExport = require("../src/ArmoryExport");
const { RECIPES_LUA, recipeId } = require("./helpers");

const book = RecipeBook.parse(RECIPES_LUA);

const recipe = name => ({ id: recipeId(name), name });

test("reads every profession block", () => {
  assert.equal(book.size, 3);
});

test("matches a recipe to its spell id by name, ignoring case", () => {
  assert.deepEqual(book.match("Tailoring", "linen cloak"), { spell: 2387 });
  assert.deepEqual(book.match("Mining", "Smelt Silver"), { spell: 2658 });
});

test("matches curly apostrophes and extra spaces", () => {
  const withQuote = RecipeBook.parse(`{ "Cooking", { "Food" }, [[
1;2;1;1;0;T;;Kaldorei Spider Kabob's Delight;1:1
]] },`);
  assert.deepEqual(withQuote.match("Cooking", "Kaldorei  Spider Kabob’s Delight"), { spell: 1 });
});

test("skips abilities the Armory lists among the recipes", () => {
  assert.deepEqual(book.match("Mining", "Mining"), { skip: true });
  assert.deepEqual(book.match("Enchanting", "Disenchant"), { skip: true });
});

test("reports names the list doesn't have, or has twice", () => {
  assert.deepEqual(book.match("Tailoring", "Bolt of Linen Cloth"), { unmatched: "missing" });
  assert.deepEqual(book.match("Tailoring", "Faction Banner"), { unmatched: "ambiguous" });
  assert.deepEqual(book.match("Alchemy", "Minor Healing Potion"), { unmatched: "missing" });
});

test("the item a recipe makes settles a name the list has twice, or a renamed recipe", () => {
  assert.deepEqual(book.match("Tailoring", "Faction Banner", 2), { spell: 1263425 });
  assert.deepEqual(book.match("Tailoring", "Shadoweave Hood", 10001), { spell: 12081 });
  assert.deepEqual(book.match("Tailoring", "Faction Banner", 999), { unmatched: "ambiguous" });
});

test("export: spells per profession in the addon's order, unknown professions left out", () => {
  const state = {
    chars: {
      "zed-zulu": { name: "Zed", surname: "Zulu", modified: "Sun, 13 Dec 2026 06:24:13 GMT", professions: [
        { name: "Cooking", skill: 40, max: 75, recipes: [recipe("Charred Wolf Meat"), recipe("Basic Campfire")] },
        { name: "Tailoring", skill: 150, max: 225,
          recipes: [recipe("Small Silk Pack"), recipe("Linen Cloak"), recipe("Faction Banner")] },
        { name: "Archaeology", skill: 1, max: 75, recipes: [recipe("Old Pot")] },
      ] },
      "amy-apple": { name: "Amy", surname: "Apple", modified: "Sat, 12 Dec 2026 06:00:00 GMT", professions: [
        { name: "Mining", skill: 300, max: 300, recipes: [recipe("Mining"), recipe("Smelt Copper")] },
      ] },
      "no-craft": { name: "No", surname: "Craft", modified: "Sat, 12 Dec 2026 06:00:00 GMT", professions: [] },
    },
  };
  const exporter = new ArmoryExport(book);
  assert.deepEqual(exporter.idsNeedingDetails(state).sort(),
    [recipeId("Basic Campfire"), recipeId("Faction Banner")].sort());
  const { chars, recipes, unmatched } = exporter.build(state);
  assert.deepEqual(chars.map(c => c.key), ["amy apple", "zed zulu"]);
  const zed = chars[1];
  assert.equal(zed.name, "Zed Zulu");
  assert.equal(zed.scanned, Date.parse("Sun, 13 Dec 2026 06:24:13 GMT") / 1000);
  assert.deepEqual(zed.professions, [
    { code: "ta", skill: 150, max: 225, spells: [2387, 3915], fresh: [recipeId("Faction Banner")] },
    { code: "co", skill: 40, max: 75, spells: [2538], fresh: [recipeId("Basic Campfire")] },
  ]);
  assert.deepEqual(chars[0].professions, [{ code: "mi", skill: 300, max: 300, spells: [2657], fresh: [] }]);
  assert.deepEqual(unmatched.map(u => [u.profession, u.name, u.reason]), [
    ["Cooking", "Basic Campfire", "missing"],
    ["Tailoring", "Faction Banner", "ambiguous"],
  ]);
  assert.deepEqual(recipes.map(r => [r.code, r.name]).sort(), [["co", "Basic Campfire"], ["ta", "Faction Banner"]]);
});

test("export: details from Blizzard resolve twins and describe new recipes", () => {
  const details = new RecipeDetails({
    [recipeId("Faction Banner")]: { name: "Faction Banner", item: 2, reagents: "2996:1" },
    [recipeId("Invoker's Cord")]: { name: "Invoker's Cord", item: 215366, reagents: "4305:3,2321:1" },
  });
  const state = { chars: { "amy-apple": { name: "Amy", surname: "Apple", modified: "Sat, 12 Dec 2026 06:00:00 GMT",
    professions: [{ name: "Tailoring", skill: 150, max: 225, recipes: [recipe("Faction Banner"), recipe("Invoker's Cord")] }] } } };
  const { chars, recipes } = new ArmoryExport(book, details).build(state);
  assert.deepEqual(chars[0].professions[0].spells, [1263425]);
  assert.deepEqual(chars[0].professions[0].fresh, [recipeId("Invoker's Cord")]);
  assert.deepEqual(recipes, [{ id: recipeId("Invoker's Cord"), code: "ta", name: "Invoker's Cord", item: 215366,
    reagents: "4305:3,2321:1" }]);
});
