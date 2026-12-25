const { EventEmitter } = require("events");
const BlueTracker = require("./BlueTracker");
const JsonStore = require("../JsonStore");

/**
 * WoW Forever's blue posts: checks the forums every 15 minutes, keeps the latest 50 with their full text, and
 * remembers which ones the person has read. The first check after the app is installed only learns what's there, so
 * installing doesn't announce weeks of old posts. After that, every post the app hasn't held before is new: it emits
 * "new-posts" (newest first), and "changed" whenever its snapshot changes.
 */
class BluePosts extends EventEmitter {
  static CHECK_MS = 15 * 60 * 1000;
  static CATEGORY_REFRESH_MS = 24 * 60 * 60 * 1000;
  static KEEP = 50;
  static EXCERPT = 280;
  static FALLBACK_CATEGORIES = Object.freeze([346, 347, 352]);
  static ENTITIES = Object.freeze({ amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", hellip: "…",
    rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", ndash: "–", mdash: "—", bull: "•", middot: "·", times: "×",
    copy: "©", reg: "®", trade: "™", deg: "°" });

  /**
   * @param {object} options
   * @param {string} options.file where the posts and what's been read are kept
   * @param {import("../ActivityLog")} options.log
   * @param {typeof fetch} [options.fetchImpl]
   */
  constructor({ file, log, fetchImpl = fetch }) {
    super();
    this.store = new JsonStore(file, () => ({}));
    this.log = log;
    this.fetchImpl = fetchImpl;
    this.state = { posts: [], read: [], baseline: false, categories: null, lastCheck: null, ...this.store.load() };
    this.timer = null;
    this.checking = false;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.check(), BluePosts.CHECK_MS);
    this.check();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * @returns {Promise<object[]>} the posts that are new to the app, newest first
   */
  async check() {
    if (this.checking) return [];
    this.checking = true;
    try {
      const fresh = await this.fetchNew(new BlueTracker({ fetchImpl: this.fetchImpl }));
      this.state.lastCheck = { at: Date.now(), ok: true };
      this.save();
      fresh.forEach(post => this.log.info(`New blue post: ${post.title} (${post.author}).`));
      this.emit("changed");
      if (fresh.length) this.emit("new-posts", fresh.map(post => this.summary(post)));
      return fresh;
    } catch (error) {
      if (!this.state.lastCheck || this.state.lastCheck.ok) this.log.warn(`Couldn't check for blue posts: ${error.message}`);
      this.state.lastCheck = { at: Date.now(), ok: false, error: error.message };
      this.save();
      this.emit("changed");
      return [];
    } finally {
      this.checking = false;
    }
  }

  /**
   * @param {BlueTracker} tracker
   * @returns {Promise<object[]>}
   */
  async fetchNew(tracker) {
    const categories = await this.categories(tracker);
    const held = new Set(this.state.posts.map(post => post.id));
    const listed = (await tracker.bluePosts()).filter(p => categories.includes(p.category_id) && !held.has(p.id));
    const fresh = [];
    for (const item of listed) {
      const full = await tracker.post(item.id);
      fresh.push(BluePosts.describe(item, full, await BluePosts.context(tracker, item, full)));
    }
    fresh.sort((a, b) => b.createdAt - a.createdAt);
    this.state.posts = [...fresh, ...this.state.posts].sort((a, b) => b.createdAt - a.createdAt).slice(0, BluePosts.KEEP);
    if (this.state.baseline) return fresh;
    this.state.baseline = true;
    this.state.read = this.state.posts.map(post => post.id);
    return [];
  }

  /**
   * @param {BlueTracker} tracker
   * @returns {Promise<number[]>} the WoW Forever forum sections, looked up once a day
   */
  async categories(tracker) {
    const cached = this.state.categories;
    if (cached && Date.now() - cached.at < BluePosts.CATEGORY_REFRESH_MS) return cached.ids;
    try {
      this.state.categories = { at: Date.now(), ids: await tracker.foreverCategories() };
      return this.state.categories.ids;
    } catch {
      return cached ? cached.ids : [...BluePosts.FALLBACK_CATEGORIES];
    }
  }

  /**
   * A reply on its own can be one line ("This is now live"), so it keeps the post it answers, or else the thread's
   * first post, the way the forum shows a reply under what it's about.
   *
   * @param {BlueTracker} tracker
   * @param {object} listed the tracker's entry
   * @param {{reply_to_post_number?: number}} full the post itself
   * @returns {Promise<object|null>}
   */
  static async context(tracker, listed, full) {
    const replyTo = Number(full.reply_to_post_number) || null;
    const number = replyTo || (Number(listed.post_number) > 1 ? 1 : null);
    if (!number) return null;
    try {
      const other = await tracker.postInThread(listed.topic_id, number);
      return {
        postNumber: number,
        replyTo: Boolean(replyTo),
        author: other.name || other.username || "someone",
        authorTitle: other.user_title || "",
        blue: other.staff === true,
        cooked: String(other.cooked || ""),
      };
    } catch {
      return null;
    }
  }

  /**
   * @param {object} listed the tracker's entry
   * @param {{cooked: string}} full the post itself
   * @param {object|null} [context] what the post replies to
   * @returns {object}
   */
  static describe(listed, full, context = null) {
    const cooked = String(full.cooked || "");
    return {
      id: listed.id,
      title: listed.topic_title || "Blue post",
      author: listed.name || listed.username || "Blizzard",
      authorTitle: listed.user_title || "",
      createdAt: Date.parse(listed.created_at) || Date.now(),
      postNumber: Number(listed.post_number) || 1,
      topicId: Number(listed.topic_id) || null,
      url: BlueTracker.threadUrl(listed),
      excerpt: BluePosts.preview(BluePosts.plain(cooked)),
      cooked,
      context,
    };
  }

  /**
   * @param {string} text
   * @returns {string} the start of the text, ended at a word
   */
  static preview(text) {
    if (text.length <= BluePosts.EXCERPT) return text;
    const cut = text.slice(0, BluePosts.EXCERPT);
    const space = cut.lastIndexOf(" ");
    return `${(space > BluePosts.EXCERPT / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, "")}…`;
  }

  /**
   * @param {string} html
   * @returns {string} its text, for a short preview
   */
  static plain(html) {
    const text = html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ");
    return BluePosts.decode(text).replace(/\s+/g, " ").trim();
  }

  /**
   * @param {string} text
   * @returns {string} the text with HTML entities replaced
   */
  static decode(text) {
    return text
      .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
      .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
      .replace(/&([a-z]+);/gi, (whole, name) => BluePosts.ENTITIES[name.toLowerCase()] ?? whole);
  }

  /**
   * @param {number} id
   */
  markRead(id) {
    if (this.state.read.includes(id)) return;
    const held = new Set(this.state.posts.map(post => post.id));
    this.state.read = [...this.state.read.filter(readId => held.has(readId)), id];
    this.save();
    this.emit("changed");
  }

  /**
   * @param {number} id
   * @returns {object|null} the post with its full text and what it replies to
   */
  post(id) {
    const found = this.state.posts.find(post => post.id === Number(id));
    return found ? { ...this.summary(found), cooked: found.cooked, context: found.context || null } : null;
  }

  /**
   * @param {object} post
   * @returns {object} the post without its full text, as lists show it
   */
  summary(post) {
    const { cooked, context, ...rest } = post;
    return { ...rest, unread: !this.state.read.includes(post.id) };
  }

  /**
   * @returns {{posts: object[], unread: number, latestId: number|null, lastCheck: object|null}}
   */
  snapshot() {
    const posts = this.state.posts.map(post => this.summary(post));
    return {
      posts,
      unread: posts.filter(post => post.unread).length,
      latestId: posts.length ? posts[0].id : null,
      lastCheck: this.state.lastCheck,
    };
  }

  save() {
    this.store.save(this.state);
  }
}

module.exports = BluePosts;
