const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const BluePosts = require("../src/blueposts/BluePosts");
const BlueTracker = require("../src/blueposts/BlueTracker");
const { tempDir, FakeForum } = require("./helpers");

function fakeLog() {
  const lines = [];
  return { lines, info: text => lines.push(text), warn: text => lines.push(`warn: ${text}`), error: text => lines.push(text) };
}

function setUp() {
  const forum = new FakeForum();
  const log = fakeLog();
  const file = path.join(tempDir(), "blue-posts.json");
  const make = () => new BluePosts({ file, log, fetchImpl: forum.fetch });
  return { forum, log, file, make, blue: make() };
}

test("the first check only learns what's there and keeps WoW Forever's posts", async () => {
  const { forum, blue } = setUp();
  forum.add(1, { category: 347 });
  forum.add(2, { category: 171 });
  forum.add(3, { category: 352 });
  forum.add(4, { category: 346 });
  const announced = [];
  blue.on("new-posts", posts => announced.push(posts));

  const fresh = await blue.check();

  assert.deepEqual(fresh, []);
  assert.deepEqual(announced, []);
  const shot = blue.snapshot();
  assert.deepEqual(shot.posts.map(post => post.id).sort(), [1, 3, 4]);
  assert.equal(shot.unread, 0);
  assert.equal(shot.lastCheck.ok, true);
  assert.ok(!forum.requests.some(url => url.endsWith("/posts/2.json")), "posts outside WoW Forever aren't read");
});

test("a post the app hasn't held before is announced, unread until opened, and remembered", async () => {
  const { forum, log, make, blue } = setUp();
  forum.add(1);
  await blue.check();
  forum.add(5, { title: "WoW Forever Class Tuning Incoming", at: "2026-12-14T17:00:00Z" });
  const announced = [];
  blue.on("new-posts", posts => announced.push(posts));

  const fresh = await blue.check();

  assert.equal(fresh.length, 1);
  assert.equal(announced.length, 1);
  const [post] = announced[0];
  assert.equal(post.title, "WoW Forever Class Tuning Incoming");
  assert.equal(post.unread, true);
  assert.equal(post.cooked, undefined, "the popup gets a summary, not the whole post");
  assert.equal(post.url, `${BlueTracker.BASE}/t/blue-post-5/1005/1`);
  assert.ok(log.lines.includes("New blue post: WoW Forever Class Tuning Incoming (Kaivax)."));
  assert.equal(blue.snapshot().unread, 1);
  assert.equal(blue.snapshot().latestId, 5);
  assert.equal(blue.post(5).cooked, "<p>Post 5 &amp; more</p>");
  assert.equal(blue.post(99), null);

  blue.markRead(5);
  assert.equal(blue.snapshot().unread, 0);

  const again = make();
  assert.deepEqual(again.snapshot().posts.map(p => p.id), [5, 1]);
  assert.equal(again.snapshot().unread, 0);
  assert.deepEqual(await again.check(), [], "nothing is new twice");
});

test("a failed check keeps the posts and says so once", async () => {
  const { forum, log, blue } = setUp();
  forum.add(1);
  await blue.check();
  forum.down = true;

  await blue.check();
  await blue.check();

  assert.equal(blue.snapshot().posts.length, 1);
  assert.equal(blue.snapshot().lastCheck.ok, false);
  assert.equal(log.lines.filter(line => line.startsWith("warn: Couldn't check for blue posts")).length, 1);
  forum.down = false;
  await blue.check();
  assert.equal(blue.snapshot().lastCheck.ok, true);
});

test("the first check that fails doesn't use up the quiet first look", async () => {
  const { forum, blue } = setUp();
  forum.add(1);
  forum.down = true;
  await blue.check();
  forum.down = false;
  const announced = [];
  blue.on("new-posts", posts => announced.push(posts));

  await blue.check();

  assert.deepEqual(announced, []);
  assert.equal(blue.snapshot().unread, 0);
});

test("forum sections are looked up once a day, with WoW Forever's known sections if that fails", async () => {
  const { forum, blue } = setUp();
  forum.categoriesWork = false;
  forum.add(1, { category: 352 });
  forum.add(2, { category: 354 });

  await blue.check();
  assert.deepEqual(blue.snapshot().posts.map(post => post.id), [1]);

  forum.categoriesWork = true;
  await blue.check();
  await blue.check();
  assert.equal(forum.requests.filter(url => url.includes("/categories.json")).length, 2);
});

test("only the latest 50 posts are kept", async () => {
  const { forum, blue } = setUp();
  for (let id = 1; id <= 20; id++) forum.add(id, { at: new Date(Date.UTC(2026, 10, 1) + id * 3600000).toISOString() });
  await blue.check();
  for (let id = 21; id <= 60; id++) {
    forum.tracker = [];
    forum.add(id, { at: new Date(Date.UTC(2026, 10, 1) + id * 3600000).toISOString() });
    await blue.check();
  }

  const ids = blue.snapshot().posts.map(post => post.id);
  assert.equal(ids.length, BluePosts.KEEP);
  assert.equal(ids[0], 60);
  assert.equal(ids.at(-1), 11);
  assert.equal(blue.snapshot().unread, 40);
});

test("a reply keeps the post it answers, or else the thread's first post", async () => {
  const { forum, blue } = setUp();
  forum.add(1);
  await blue.check();
  forum.inThread(77, 1, { name: "Kaivax", user_title: "Community Manager", staff: true, cooked: "<p>Raid items are changing.</p>" });
  forum.inThread(78, 12, { username: "Surian", cooked: "<p>Is Onyxia bugged?</p>" });
  forum.add(2, { topic: 77, postNumber: 389, cooked: "<p>This change is now live.</p>" });
  forum.add(3, { topic: 78, postNumber: 13, replyTo: 12, cooked: "<p>We're looking at it.</p>" });
  forum.add(4, { topic: 79, postNumber: 5, cooked: "<p>The first post is gone.</p>" });

  await blue.check();

  assert.deepEqual(blue.post(2).context, { postNumber: 1, replyTo: false, author: "Kaivax",
    authorTitle: "Community Manager", blue: true, cooked: "<p>Raid items are changing.</p>" });
  assert.deepEqual(blue.post(3).context, { postNumber: 12, replyTo: true, author: "Surian", authorTitle: "", blue: false,
    cooked: "<p>Is Onyxia bugged?</p>" });
  assert.equal(blue.post(4).context, null, "a post whose context can't be read is still kept");
  assert.equal(blue.post(1).context, null);
  assert.equal(blue.snapshot().posts.find(post => post.id === 2).context, undefined, "lists don't carry it");
});

test("previews are plain text, ended at a word", () => {
  assert.equal(BluePosts.plain("<h1>Hotfixes</h1>\n<p>Fixed <b>Onyxia</b> &amp; friends &#8217;s &hellip;</p>"),
    "Hotfixes Fixed Onyxia & friends ’s …");
  assert.equal(BluePosts.plain("<style>.x{}</style><p>Hi</p>"), "Hi");
  const long = BluePosts.describe({ id: 7, topic_title: "Long" }, { cooked: `<p>${"word, ".repeat(200)}</p>` });
  assert.ok(long.excerpt.length <= BluePosts.EXCERPT + 1);
  assert.match(long.excerpt, /^(word, )+word…$/);
  assert.equal(long.author, "Blizzard");
  assert.equal(BluePosts.preview("Short."), "Short.");
});
