const fs = require("fs");
const os = require("os");
const path = require("path");
const BlueTracker = require("../src/blueposts/BlueTracker");

const RECIPES_LUA = `local _, CG = ...
CG.RecipeList = {
  { "Mining", { "Smelting" }, [[
2657;2840;1;1;0;T;;Smelt Copper;2770:1
2658;2842;65;1;0;T;;Smelt Silver;2775:1
]] },
  { "Tailoring", { "Cloth", "Other" }, [[
2387;2570;1;1;0;T;;Linen Cloak;2996:1
1229504;1;100;2;0;T;;Faction Banner;2996:1
1263425;2;100;2;0;T;;Faction Banner;2996:2
3915;4245;150;1;0;V;;Small Silk Pack;4305:3
12081;10001;210;1;0;D;;Shadoweave Mask;4339:2
3758;4344;175;1;0;T;;Green Silk Pack;4305:5
]] },
  { "Cooking", { "Food" }, [[
2538;2679;1;1;0;T;;Charred Wolf Meat;2672:1
]] },
}
`;

/**
 * @returns {string} a fresh empty folder
 */
function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "companion-test-"));
}

/**
 * @param {string} root a folder to build a fake _forever_ install in
 * @param {{armory?: string|null, logs?: string|null, blue?: string|null, toc?: string[]}} [options] the Armory.lua,
 *   WarcraftLogs.lua and BluePosts.lua to ship, or null for an addon without one (BluePosts.lua isn't shipped unless
 *   given), and the files its .toc lists
 * @returns {string} the _forever_ folder
 */
function fakeWow(root, { armory = "local _, CG = ...\nCG.ArmoryData = nil\n",
  logs = "local _, CG = ...\nCG.WarcraftLogsData = { taken = 0, reports = {} }\n", blue = null, toc = [] } = {}) {
  const forever = path.join(root, "World of Warcraft", "_forever_");
  const addon = path.join(forever, "Interface", "AddOns", "CrusadeGuildAddon");
  fs.mkdirSync(path.join(addon, "Data"), { recursive: true });
  fs.writeFileSync(path.join(addon, "Data", "Recipes.lua"), RECIPES_LUA);
  const tocLines = ["## Title: Crusade", "## Version: 0.12.1", ...toc, ""];
  fs.writeFileSync(path.join(addon, "CrusadeGuildAddon.toc"), tocLines.join("\n"));
  if (armory !== null) fs.writeFileSync(path.join(addon, "Data", "Armory.lua"), armory);
  if (logs !== null) fs.writeFileSync(path.join(addon, "Data", "WarcraftLogs.lua"), logs);
  if (blue !== null) fs.writeFileSync(path.join(addon, "Data", "BluePosts.lua"), blue);
  return forever;
}

/**
 * @returns {object} a cipher that marks text instead of encrypting it, so tests can tell it was used
 */
function fakeCipher() {
  return {
    available: async () => true,
    encrypt: async text => Buffer.from(`enc:${text}`),
    decrypt: async data => ({ result: data.toString().replace(/^enc:/, ""), shouldReEncrypt: false }),
  };
}

/**
 * A stand-in for Blizzard's API: answers by path, honours If-Modified-Since, and records every request.
 */
class FakeBlizzard {
  constructor() {
    this.requests = [];
    this.routes = new Map();
    this.tokenStatus = 200;
  }

  /**
   * @param {string} pathPrefix the API path, without the query
   * @param {object|number} answer a body (served as 200) or a status
   * @param {string} [modified] its Last-Modified
   */
  on(pathPrefix, answer, modified = "Sun, 13 Dec 2026 06:24:13 GMT") {
    this.routes.set(pathPrefix, { answer, modified });
    return this;
  }

  get fetch() {
    return async (url, init = {}) => {
      this.requests.push({ url, init });
      if (url.startsWith("https://oauth.battle.net/token")) {
        return FakeBlizzard.response(this.tokenStatus, { access_token: "token", expires_in: 86399 });
      }
      const route = this.routes.get(new URL(url).pathname);
      if (!route) return FakeBlizzard.response(404, null);
      if (typeof route.answer === "number") return FakeBlizzard.response(route.answer, null);
      const since = init.headers && init.headers["If-Modified-Since"];
      if (since && since === route.modified) return FakeBlizzard.response(304, null, route.modified);
      return FakeBlizzard.response(200, route.answer, route.modified);
    };
  }

  static response(status, body, modified = null) {
    return {
      status,
      ok: status >= 200 && status < 300,
      headers: { get: name => (name.toLowerCase() === "last-modified" ? modified : null) },
      json: async () => body,
    };
  }
}

/**
 * @param {string} name
 * @param {string} surname
 * @param {number} [level]
 */
function rosterMember(name, surname, level = 60) {
  const slug = `${name}-${surname}`.toLowerCase();
  return { character: { name, surname, slug, level }, rank: 8 };
}

const RECIPE_IDS = new Map();

/**
 * @param {string} name
 * @returns {number} the same made-up Armory recipe id for the same name, every time
 */
function recipeId(name) {
  if (!RECIPE_IDS.has(name)) RECIPE_IDS.set(name, 50000 + RECIPE_IDS.size);
  return RECIPE_IDS.get(name);
}

/**
 * @param {object} professionsByName e.g. { Tailoring: ["Linen Cloak"] }
 * @param {string[]} [secondaries] names among them that are secondary professions
 */
function professionsBody(professionsByName, secondaries = ["Cooking", "First Aid", "Fishing"]) {
  const body = { primaries: [], secondaries: [] };
  for (const [name, recipes] of Object.entries(professionsByName)) {
    const entry = {
      profession: { name, id: 1 },
      tiers: [{ skill_points: 150, max_skill_points: 225, known_recipes: recipes.map(r => ({ id: recipeId(r), name: r })) }],
    };
    (secondaries.includes(name) ? body.secondaries : body.primaries).push(entry);
  }
  return body;
}

/**
 * @param {string} name
 * @param {number} item the item it makes, 0 for none
 * @param {object[]} [reagents] { id, quantity }
 * @returns {object} Blizzard's recipe answer
 */
function recipeBody(name, item, reagents = []) {
  return {
    id: recipeId(name),
    name,
    crafted_item: item ? { id: item, name } : undefined,
    reagents: reagents.map(r => ({ reagent: { id: r.id, name: "x" }, quantity: r.quantity })),
  };
}

/**
 * A stand-in for Warcraft Logs' GraphQL API. It answers each kind of query the sync sends from what the test put in,
 * and records every query. Searches (guild lists, rankings, character pages) fail like the real thing when the
 * hourly search budget is used up.
 */
class FakeWarcraftLogs {
  static GUILD = 833359;
  static ZONES = { 3001: [251084], 3002: [3337, 3338], 3003: [3483] };

  constructor() {
    this.queries = [];
    this.tokenStatus = 200;
    this.searchBudgetGone = false;
    this.guildReports = [];
    this.reports = new Map();
    this.gear = new Map();
    this.ranked = new Map();
    this.characters = new Map();
    this.fightRankings = new Map();
  }

  /**
   * @param {object} raw a report as rawReport() builds it
   * @param {{tagged?: boolean}} [options] whether the guild's report list shows it
   */
  addReport(raw, { tagged = false } = {}) {
    this.reports.set(raw.code, raw);
    if (tagged) this.guildReports.push({ code: raw.code, startTime: raw.startTime, endTime: raw.endTime });
    return this;
  }

  get fetch() {
    return async (url, init = {}) => {
      if (url.includes("/oauth/token")) {
        return FakeWarcraftLogs.response(this.tokenStatus, { access_token: "wcl-token", expires_in: 31104000 });
      }
      const { query, variables } = JSON.parse(init.body);
      this.queries.push({ query, variables });
      try {
        return FakeWarcraftLogs.response(200, { data: this.answer(query, variables) });
      } catch (error) {
        return FakeWarcraftLogs.response(200, { errors: [{ message: error.message }], data: null });
      }
    };
  }

  /**
   * @param {string} kind e.g. "masterData"
   * @returns {number} how many queries of that kind were sent
   */
  count(kind) {
    return this.queries.filter(q => q.query.includes(kind)).length;
  }

  answer(query, variables) {
    if (query.includes("rateLimitData")) return { rateLimitData: { limitPerHour: 1000, pointsSpentThisHour: 42.5 } };
    if (query.includes("encounters { id }")) return this.zones();
    if (query.includes("fightRankings")) return this.search(() => this.rankingsOf(variables));
    if (query.includes("reports(guildID")) return this.search(() => this.guildList());
    if (query.includes("characterData")) return this.search(() => this.characterPages(query));
    if (query.includes("rankings(fightIDs")) return this.search(() => this.reportRankings(variables));
    if (query.includes("CombatantInfo")) return this.gearEvents(variables);
    if (query.includes("masterData")) return this.detail(variables);
    if (query.includes("{ endTime }")) return this.endTimes(query);
    throw new Error(`The fake doesn't know this query: ${query.slice(0, 80)}`);
  }

  search(answer) {
    if (this.searchBudgetGone) throw new Error("You have no database points remaining this hour.");
    return answer();
  }

  zones() {
    const worldData = {};
    for (const [id, encounters] of Object.entries(FakeWarcraftLogs.ZONES)) {
      worldData[`z${id}`] = { id: Number(id), encounters: encounters.map(e => ({ id: e })) };
    }
    return { worldData };
  }

  rankingsOf({ id, page }) {
    const rankings = page === 1 ? this.fightRankings.get(id) || [] : [];
    return { worldData: { encounter: { fightRankings: { rankings, hasMorePages: false } } } };
  }

  guildList() {
    return { reportData: { reports: { total: this.guildReports.length, has_more_pages: false, data: this.guildReports } } };
  }

  characterPages(query) {
    const characterData = {};
    for (const [, alias, id] of query.matchAll(/(c\d+): character\(id: (\d+)\)/g)) {
      const reports = this.characters.get(Number(id));
      characterData[alias] = reports ? { recentReports: { data: reports } } : null;
    }
    return { characterData };
  }

  reportRankings({ code }) {
    return { reportData: { report: { rankings: { data: [{ roles: { dps: { characters: this.ranked.get(code) || [] } } }] } } } };
  }

  gearEvents({ code }) {
    return { reportData: { report: { events: { data: this.gear.get(code) || [], nextPageTimestamp: null } } } };
  }

  detail({ code }) {
    const raw = this.reports.get(code);
    if (!raw) throw new Error("This report does not exist or is private.");
    return { reportData: { report: raw } };
  }

  endTimes(query) {
    const reportData = {};
    for (const [, alias, code] of query.matchAll(/(r\d+): report\(code: "([^"]+)"\)/g)) {
      const raw = this.reports.get(code);
      reportData[alias] = raw ? { endTime: raw.endTime } : null;
    }
    return { reportData };
  }

  static response(status, body) {
    return {
      status,
      ok: status >= 200 && status < 300,
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  }
}

/**
 * @param {string} code
 * @param {object} options
 * @param {number} options.start when the report starts (ms)
 * @param {string[]} options.players
 * @param {object[]} options.fights { id, encounterID, name, kill, hp, from, to (ms into the report), size, players
 *   (indexes into players) }
 * @param {string} [options.title]
 * @param {string} [options.by]
 * @returns {object} the report as Warcraft Logs gives it
 */
function rawReport(code, { start, players, fights, title = "Crusade raid", by = "Surian" }) {
  const actors = players.map((name, i) => ({ id: 100 + i, name }));
  const end = Math.max(...fights.map(f => f.to));
  return {
    code,
    title,
    startTime: start,
    endTime: start + end,
    zone: { id: 3001, name: "Onyxia" },
    owner: { id: 1, name: by },
    masterData: { actors },
    fights: fights.map(f => ({
      id: f.id,
      encounterID: f.encounterID,
      name: f.name,
      kill: f.kill,
      bossPercentage: f.kill ? 0 : f.hp,
      fightPercentage: f.kill ? 0 : f.hp,
      startTime: f.from,
      endTime: f.to,
      size: f.size ?? f.players.length,
      friendlyPlayers: f.players.map(i => 100 + i),
    })),
  };
}

/**
 * @param {number} count
 * @returns {string[]} that many made-up raider names
 */
function raiderNames(count) {
  return Array.from({ length: count }, (_, i) => `Raider${String.fromCharCode(65 + i)}`);
}

/**
 * The parts of Blizzard's forums the app reads: the category list, the blue tracker and each post's full text.
 */
class FakeForum {
  constructor() {
    this.categoriesWork = true;
    this.down = false;
    this.tracker = [];
    this.full = new Map();
    this.threads = new Map();
    this.requests = [];
    this.fetch = this.fetch.bind(this);
  }

  /**
   * @param {number} id
   * @param {object} [options]
   * @returns {object} the tracker's entry for the post
   */
  add(id, { category = 347, title = `Blue post ${id}`, at = `2026-12-${String(id % 28 + 1).padStart(2, "0")}T18:00:00Z`,
    cooked = `<p>Post ${id} &amp; more</p>`, topic = 1000 + id, postNumber = 1, replyTo = null } = {}) {
    const listed = {
      id, created_at: at, topic_id: topic, topic_title: title, topic_slug: `blue-post-${id}`, category_id: category,
      post_number: postNumber, username: "Kaivax", name: "Kaivax", user_title: "Community Manager", excerpt: "",
    };
    this.tracker.unshift(listed);
    this.full.set(id, { id, cooked, reply_to_post_number: replyTo });
    return listed;
  }

  /**
   * @param {number} topic
   * @param {number} number
   * @param {object} post what the forum has at that place in the thread
   */
  inThread(topic, number, post) {
    this.threads.set(`${topic}/${number}`, post);
  }

  async fetch(url) {
    this.requests.push(url);
    const route = url.replace(BlueTracker.BASE, "");
    if (this.down) return FakeForum.answer(503);
    if (route.startsWith("/categories.json")) return this.categoriesWork ? FakeForum.answer(200, this.categories()) : FakeForum.answer(500);
    if (route === "/groups/blizzard-tracker/posts.json") return FakeForum.answer(200, { posts: this.tracker });
    const post = route.match(/^\/posts\/(\d+)\.json$/);
    if (post && this.full.has(Number(post[1]))) return FakeForum.answer(200, this.full.get(Number(post[1])));
    const placed = route.match(/^\/posts\/by_number\/(\d+)\/(\d+)\.json$/);
    if (placed && this.threads.has(`${placed[1]}/${placed[2]}`)) return FakeForum.answer(200, this.threads.get(`${placed[1]}/${placed[2]}`));
    return FakeForum.answer(404);
  }

  categories() {
    return {
      category_list: {
        categories: [
          { id: 171, subcategory_list: [] },
          { id: 346, subcategory_list: [{ id: 347, parent_category_id: 346 }, { id: 352, parent_category_id: 346 }] },
          { id: 353, subcategory_list: [{ id: 354, parent_category_id: 353 }] },
        ],
      },
    };
  }

  static answer(status, body = {}) {
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  }
}

module.exports = { RECIPES_LUA, tempDir, fakeWow, fakeCipher, FakeBlizzard, rosterMember, professionsBody, recipeId,
  recipeBody, FakeWarcraftLogs, rawReport, raiderNames, FakeForum };
