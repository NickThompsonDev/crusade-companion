const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const BluePictures = require("../src/blueposts/BluePictures");
const BluePosts = require("../src/blueposts/BluePosts");
const BluePostsFile = require("../src/blueposts/BluePostsFile");
const BlueTracker = require("../src/blueposts/BlueTracker");
const ForumText = require("../src/blueposts/ForumText");
const PictureDecoder = require("../src/blueposts/PictureDecoder");
const TgaPicture = require("../src/blueposts/TgaPicture");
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

const FORUM_POST = `<h2><a name="p-1-hotfixes-1" class="anchor" href="#p-1-hotfixes-1"></a><strong>Hotfixes</strong></h2>
<hr>
<p><strong>Classes</strong></p>
<ul>
<li><strong>Mage</strong>
<ul>
<li>Ice Barrier increased by 20% &amp; more.</li>
</ul>
</li>
</ul>
<ol start="3"><li>Third</li><li>Fourth</li></ol>
<p>Read the <a href="/en/wow/t/notes/123">patch notes</a> or ask @<a class="mention" href="/u/kaivax">Kaivax</a>. Damage | Healing<br>line two</p>
<p><strong>Example 1:</strong> before</p>
<div class="lightbox-wrapper"><a class="lightbox" href="https://cdn.example/x.png" title="image (1)"><img src="https://cdn.example/x.png" alt="image (1)"><div class="meta"><span class="filename">image (1)</span><span class="informations">286×177 5 KB</span></div></a></div>
<img src="https://emoji.example/x.png" title=":right_arrow:" class="emoji" alt=":right_arrow:">
<p><img src="https://cdn.example/y.png" alt="Hood of Twisted Renewal"></p>
<aside class="quote no-group"><div class="title"><div class="quote-controls"></div><img alt="" class="avatar" src="a.png"> Surian:</div><blockquote><p>Is Onyxia bugged?</p></blockquote></aside>
<div class="youtube-onebox lazy-video-container" data-video-id="abc123" data-video-title="The WoW Forever Podcast" data-provider-name="youtube"><a href="https://www.youtube.com/watch?v=abc123" class="video-thumbnail"><img class="youtube-thumbnail" src="t.jpg"></a></div>
<pre><code>/cast  Frostbolt</code></pre>
<script>alert(1)</script>`;

test("a forum post becomes blocks the game can show", () => {
  const { blocks, links } = ForumText.convert(FORUM_POST);
  assert.deepEqual(blocks, [
    ["h", "Hotfixes", 2],
    ["hr"],
    ["h", "Classes", 3],
    ["li", "|cffffffffMage|r", 1],
    ["li", "Ice Barrier increased by 20% & more.", 2],
    ["li", "Third", 1, 3],
    ["li", "Fourth", 1, 4],
    ["p", "Read the patch notes or ask @Kaivax. Damage || Healing\nline two"],
    ["p", "|cffffffffExample 1:|r before"],
    ["pic", "Picture", 0, "https://cdn.example/x.png"],
    ["pic", "Hood of Twisted Renewal", 0, "https://cdn.example/y.png"],
    ["quote", "Surian:"],
    ["quote", "Is Onyxia bugged?"],
    ["pic", "Video: The WoW Forever Podcast"],
    ["code", "/cast  Frostbolt"],
  ]);
  assert.deepEqual(links, [
    ["patch notes", "https://us.forums.blizzard.com/en/wow/t/notes/123"],
    ["The WoW Forever Podcast", "https://www.youtube.com/watch?v=abc123"],
  ]);
});

test("a list item's text after its own list is shown without a second number", () => {
  const { blocks } = ForumText.convert("<ol><li>One<ul><li>Inner</li></ul>after</li></ol><p>Plain</p>");
  assert.deepEqual(blocks, [["li", "One", 1, 1], ["li", "Inner", 2], ["li", "after", 1], ["p", "Plain"]]);
});

function addonPost(id, options = {}) {
  return {
    id, topicId: options.topicId || 1000 + id, postNumber: options.postNumber || 1, title: options.title || `Post ${id}`,
    author: "Kaivax", authorTitle: "Community Manager", createdAt: Date.UTC(2026, 11, 14, 21, 12), excerpt: "Short.",
    url: `https://us.forums.blizzard.com/en/wow/t/post/${id}/1`, cooked: `<p>Body ${id}</p>`, seen: Boolean(options.seen),
    context: options.context || null,
  };
}

test("the addon's file keeps each post's text and a reply's context once", () => {
  const dir = tempDir();
  const file = new BluePostsFile(path.join(dir, "BluePosts.lua"));
  assert.equal(file.write({ posts: [addonPost(1)] }).reason, "missing");
  fs.writeFileSync(file.file, "local _, CG = ...\nCG.BluePostsData = { v = 1, taken = 0, posts = {}, contexts = {} }\n");
  const opener = { postNumber: 1, replyTo: false, author: "Kaivax", authorTitle: "Community Manager", cooked: "<p>Raid items</p>" };
  const posts = [
    addonPost(3, { topicId: 77, postNumber: 390, context: opener, title: "Raid | Items" }),
    addonPost(2, { topicId: 77, postNumber: 389, context: opener, seen: true }),
    addonPost(1, { seen: true }),
  ];

  const first = file.write({ posts }, 1000);
  const second = file.write({ posts }, 1000);

  assert.deepEqual([first.reason, first.at, second.reason, second.at], ["written", 1000, "unchanged", 1000]);
  const lua = fs.readFileSync(file.file, "utf8");
  assert.match(lua, /^CG\.BluePostsData = \{$/m);
  assert.match(lua, /id = 3, topic = 77, n = 390, at = 1797282720, seen = false,/);
  assert.match(lua, /title = "Raid \|\| Items", author = "Kaivax", role = "Community Manager",/);
  assert.match(lua, /ctx = "77\/1", reply = false, links = \{\},/);
  assert.match(lua, /id = 1, topic = 1001, n = 1, at = 1797282720, seen = true,/);
  assert.equal(lua.match(/\["77\/1"\] = \{/g).length, 1);
  assert.match(lua, /n = 1, blue = true, author = "Kaivax", role = "Community Manager",/, "older contexts go by the title");
  const player = BluePostsFile.render({ posts: [addonPost(9, { context: { ...opener, author: "Surian", authorTitle: "MVP",
    blue: false } })] }, 1000);
  assert.match(player, /n = 1, blue = false, author = "Surian", role = "MVP",/, "the staff mark wins over a title");
  assert.match(lua, /\{ "p", "Raid items" \},/);
  assert.equal(file.write({ posts: [...posts].reverse() }, 1000).at, 1001, "taken goes up even within the same second");
});

test("a picture in the addon's file names its texture, and the file lists its sizes", () => {
  const post = addonPost(5, { seen: true });
  post.cooked = `<p>Before</p><img src="https://cdn.example/a.png" alt="image"><img src="https://cdn.example/b.png" alt="Hood">`;
  const pictures = new Map([["https://cdn.example/a.png", { key: "aaaaaaaaaaaa", w: 286, h: 177, tw: 512, th: 256 }]]);

  const lua = BluePostsFile.render({ posts: [post], pictures }, 1000);

  assert.deepEqual(BluePostsFile.pictureUrls([post]), ["https://cdn.example/a.png", "https://cdn.example/b.png"]);
  assert.match(lua, /\{ "pic", "Picture", 0, "aaaaaaaaaaaa" \},/);
  assert.match(lua, /\{ "pic", "Hood" \},/, "a picture without a texture keeps its caption");
  assert.match(lua, /\["aaaaaaaaaaaa"\] = \{ w = 286, h = 177, tw = 512, th = 256 \},/);
  assert.doesNotMatch(lua, /cdn\.example/, "addresses stay out of the file");
});

test("a texture is a TGA with the picture in the top-left corner of a power-of-two canvas", () => {
  const red = [0, 0, 255, 255];
  const blue = [255, 0, 0, 255];
  const picture = { width: 3, height: 2, bgra: Buffer.from([...red, ...red, ...red, ...blue, ...blue, ...blue]) };

  const { data, canvasWidth, canvasHeight } = TgaPicture.encode(picture);

  assert.deepEqual([canvasWidth, canvasHeight], [4, 2]);
  assert.deepEqual([...data.subarray(0, 18)], [0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4, 0, 2, 0, 32, 8]);
  const pixel = (x, rowFromBottom) => [...data.subarray(18 + (rowFromBottom * 4 + x) * 4, 18 + (rowFromBottom * 4 + x) * 4 + 4)];
  assert.deepEqual(pixel(0, 1), red, "the picture's top row is the file's last row");
  assert.deepEqual(pixel(2, 0), blue);
  assert.deepEqual(pixel(3, 0), [0, 0, 0, 0], "the padding is transparent");
  assert.equal(TgaPicture.canvas(286), 512);
  assert.equal(TgaPicture.canvas(512), 512);
});

test("pictures are scaled to fit and get straight alpha", () => {
  const calls = [];
  const fakeImage = (width, height, bitmap) => ({
    isEmpty: () => false,
    getSize: () => ({ width, height }),
    resize: options => {
      calls.push(options);
      return fakeImage(options.width, options.height, Buffer.from([0, 0, 128, 128]));
    },
    toBitmap: () => bitmap,
  });
  const nativeImage = { createFromBuffer: data => (data.length ? fakeImage(1024, 256, null) : { isEmpty: () => true }) };
  const decoder = new PictureDecoder(nativeImage);

  const picture = decoder.decode(Buffer.from("png"), 512, 512);

  assert.deepEqual(calls, [{ width: 512, height: 128, quality: "best" }]);
  assert.deepEqual([picture.width, picture.height, ...picture.bgra], [512, 128, 0, 0, 255, 128]);
  assert.throws(() => decoder.decode(Buffer.alloc(0), 512, 512), /isn't a PNG or JPEG/);
});

function pictureSetUp() {
  const dir = path.join(tempDir(), "BluePosts");
  const fetched = [];
  const fetchImpl = async url => {
    fetched.push(url);
    if (url.includes("broken")) return { ok: false, status: 404 };
    return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(url).buffer };
  };
  const decoder = { decode: () => ({ width: 2, height: 1, bgra: Buffer.from([1, 2, 3, 255, 4, 5, 6, 255]) }) };
  const log = fakeLog();
  const file = path.join(tempDir(), "blue-pictures.json");
  const make = () => new BluePictures({ file, decoder, log, fetchImpl });
  return { dir, fetched, log, make };
}

test("each picture becomes one texture, made again only when it goes missing", async () => {
  const { dir, fetched, make } = pictureSetUp();
  const pictures = make();
  const a = "https://cdn.example/a.png";
  const b = "https://cdn.example/b.png";

  const ready = await pictures.sync(dir, [a, b, a]);
  assert.deepEqual([...ready.keys()], [a, b]);
  assert.deepEqual(ready.get(a), { key: BluePictures.key(a), w: 2, h: 1, tw: 2, th: 1 });
  assert.ok(fs.existsSync(path.join(dir, `${BluePictures.key(a)}.tga`)));

  await make().sync(dir, [a, b]);
  assert.equal(fetched.length, 2, "made textures aren't fetched again, even by a new app run");

  fs.unlinkSync(path.join(dir, `${BluePictures.key(b)}.tga`));
  await make().sync(dir, [a, b]);
  assert.deepEqual(fetched.slice(2), [b]);
});

test("textures no post shows are deleted, and a picture that fails is tried again later", async () => {
  const { dir, fetched, log, make } = pictureSetUp();
  const a = "https://cdn.example/a.png";
  const broken = "https://cdn.example/broken.png";
  await make().sync(dir, [a]);
  fs.writeFileSync(path.join(dir, "notes.txt"), "kept");

  const ready = await make().sync(dir, [broken]);
  await make().sync(dir, [broken]);

  assert.equal(ready.size, 0);
  assert.deepEqual(fs.readdirSync(dir), ["notes.txt"], "only the app's own textures are deleted");
  assert.equal(fetched.filter(url => url === broken).length, 1, "not tried again within hours");
  assert.equal(log.lines.filter(line => line.includes("Couldn't get a blue post picture")).length, 1);
  assert.equal((await new BluePictures({ file: path.join(tempDir(), "x.json"), decoder: null, log }).sync(dir, [a])).size, 0,
    "without a decoder there are no pictures");
});
