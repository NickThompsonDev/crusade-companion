const test = require("node:test");
const assert = require("node:assert/strict");
const ArmorySync = require("../src/ArmorySync");
const RecipeDetails = require("../src/RecipeDetails");
const { BattleNetClient, BattleNetError } = require("../src/BattleNetClient");
const { FakeBlizzard, rosterMember, professionsBody, recipeId, recipeBody } = require("./helpers");

const ROSTER = "/data/wow/guild/crusade/roster";
const PROFS = slug => `/profile/wow/character/${slug}/professions`;

function client(blizzard) {
  return new BattleNetClient({ clientId: "id", clientSecret: "secret", fetchImpl: blizzard.fetch, wait: async () => {} });
}

function freshState() {
  return { roster: null, chars: {} };
}

test("first run reads the roster and every member of level 10 and up", async () => {
  const blizzard = new FakeBlizzard()
    .on(ROSTER, { members: [rosterMember("Amy", "Apple"), rosterMember("Bo", "Baker", 5), rosterMember("Cy", "Cole")] })
    .on(PROFS("amy-apple"), professionsBody({ Tailoring: ["Linen Cloak"], Cooking: ["Charred Wolf Meat"] }))
    .on(PROFS("cy-cole"), 404);
  const state = freshState();
  const progress = [];
  const counts = await new ArmorySync({ client: client(blizzard), state, guild: "crusade",
    onProgress: (d, t) => progress.push(`${d}/${t}`) }).run();
  assert.deepEqual(counts, { members: 3, read: 2, changed: 1, unchanged: 0, missing: 1, failed: 0 });
  assert.equal(progress.at(-1), "2/2");
  assert.ok(!blizzard.requests.some(r => r.url.includes("bo-baker")));
  assert.deepEqual(state.chars["amy-apple"].professions, [
    { name: "Tailoring", skill: 150, max: 225, recipes: [{ id: recipeId("Linen Cloak"), name: "Linen Cloak" }] },
    { name: "Cooking", skill: 150, max: 225,
      recipes: [{ id: recipeId("Charred Wolf Meat"), name: "Charred Wolf Meat" }] },
  ]);
  assert.equal(state.chars["amy-apple"].surname, "Apple");
});

test("a second run asks with If-Modified-Since and keeps unchanged characters", async () => {
  const blizzard = new FakeBlizzard()
    .on(ROSTER, { members: [rosterMember("Amy", "Apple")] })
    .on(PROFS("amy-apple"), professionsBody({ Tailoring: ["Linen Cloak"] }));
  const state = freshState();
  await new ArmorySync({ client: client(blizzard), state, guild: "crusade" }).run();
  const before = JSON.stringify(state.chars);
  blizzard.requests = [];
  const counts = await new ArmorySync({ client: client(blizzard), state, guild: "crusade" }).run();
  assert.equal(counts.unchanged, 1);
  assert.equal(counts.changed, 0);
  assert.equal(JSON.stringify(state.chars), before);
  const asked = blizzard.requests.filter(r => !r.url.includes("oauth"));
  assert.ok(asked.every(r => r.init.headers["If-Modified-Since"]));
});

test("members who left the guild are forgotten; failed reads keep the old data", async () => {
  const blizzard = new FakeBlizzard()
    .on(ROSTER, { members: [rosterMember("Amy", "Apple"), rosterMember("Cy", "Cole")] })
    .on(PROFS("amy-apple"), professionsBody({ Tailoring: ["Linen Cloak"] }))
    .on(PROFS("cy-cole"), professionsBody({ Cooking: ["Charred Wolf Meat"] }));
  const state = freshState();
  await new ArmorySync({ client: client(blizzard), state, guild: "crusade" }).run();
  blizzard.on(ROSTER, { members: [rosterMember("Amy", "Apple")] }, "Mon, 14 Dec 2026 06:00:00 GMT");
  blizzard.on(PROFS("amy-apple"), 500);
  const counts = await new ArmorySync({ client: client(blizzard), state, guild: "crusade" }).run();
  assert.equal(counts.failed, 1);
  assert.deepEqual(Object.keys(state.chars), ["amy-apple"]);
  assert.equal(state.chars["amy-apple"].professions[0].recipes[0].name, "Linen Cloak");
});

test("a roster that can't be read stops the run", async () => {
  const blizzard = new FakeBlizzard().on(ROSTER, 403);
  await assert.rejects(new ArmorySync({ client: client(blizzard), state: freshState(), guild: "crusade" }).run(),
    /guild roster \(403\)/);
});

test("keys Battle.net refuses give a clear error", async () => {
  const blizzard = new FakeBlizzard();
  blizzard.tokenStatus = 401;
  await assert.rejects(client(blizzard).token(), BattleNetError);
});

test("the token is reused, and refreshed once when Blizzard says it expired", async () => {
  const blizzard = new FakeBlizzard().on(PROFS("amy-apple"), professionsBody({}));
  const c = client(blizzard);
  await c.professions("amy-apple");
  await c.professions("amy-apple");
  assert.equal(blizzard.requests.filter(r => r.url.includes("oauth")).length, 1);
  blizzard.on(PROFS("amy-apple"), 401);
  await c.professions("amy-apple");
  assert.equal(blizzard.requests.filter(r => r.url.includes("oauth")).length, 2);
});

test("busy (429) answers are retried", async () => {
  const blizzard = new FakeBlizzard().on(PROFS("amy-apple"), 429);
  const c = client(blizzard);
  const res = await c.professions("amy-apple");
  assert.equal(res.status, 429);
  assert.equal(blizzard.requests.filter(r => r.url.includes("professions")).length, BattleNetClient.RETRIES);
});

test("requests use Forever's namespaces and no realm", async () => {
  const blizzard = new FakeBlizzard()
    .on(PROFS("amy-apple"), professionsBody({}))
    .on("/data/wow/recipe/56361", recipeBody("Faction Banner", 279973));
  await client(blizzard).professions("amy-apple");
  await client(blizzard).recipe(56361);
  const urls = blizzard.requests.filter(r => !r.url.includes("oauth")).map(r => r.url);
  assert.deepEqual(urls, [
    "https://us.api.blizzard.com/profile/wow/character/amy-apple/professions?namespace=profile-forever-us&locale=en_US",
    "https://us.api.blizzard.com/data/wow/recipe/56361?namespace=static-forever-us&locale=en_US",
  ]);
});

test("recipe details are asked for once and kept", async () => {
  const id = recipeId("Invoker's Cord");
  const blizzard = new FakeBlizzard()
    .on(`/data/wow/recipe/${id}`, recipeBody("Invoker's Cord", 215366, [{ id: 4305, quantity: 3 }]));
  const cache = {};
  const details = new RecipeDetails(cache);
  assert.equal(await details.ensure(client(blizzard), [id, id, 777]), 2);
  assert.deepEqual(details.get(id), { name: "Invoker's Cord", item: 215366, reagents: "4305:3" });
  assert.equal(details.itemOf(777), 0);
  blizzard.requests = [];
  await details.ensure(client(blizzard), [id]);
  assert.equal(blizzard.requests.filter(r => r.url.includes("recipe")).length, 0);
});
