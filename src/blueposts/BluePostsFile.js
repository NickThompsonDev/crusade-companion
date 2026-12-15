const AddonDataFile = require("../AddonDataFile");
const ForumText = require("./ForumText");

/**
 * The addon's Data/BluePosts.lua: WoW Forever's latest blue posts, newest first, which the addon announces with a
 * "New Blue Post!" popup at login or /reload and shows in full. A reply's context (the post it answers, or its
 * thread's first post) is kept once in contexts, since several replies in one thread share it. Pictures the app made
 * into textures (see BluePictures) are named in their pic block, with their sizes in images.
 */
class BluePostsFile extends AddonDataFile {
  static VERSION = 1;

  /**
   * @param {object} data
   * @param {object[]} data.posts newest first, with cooked, context, topicId and seen (see BluePosts.forAddon)
   * @param {Map<string, object>} [data.pictures] the textures made, by picture address
   * @param {number} taken unix seconds
   * @returns {string} the Lua file
   */
  static render({ posts, pictures = new Map() }, taken) {
    const contexts = new Map();
    const shown = new Map();
    const draw = { pictures, shown };
    const lines = posts.map(post => BluePostsFile.post(post, contexts, draw));
    const contextLines = [...contexts].map(([key, context]) => BluePostsFile.context(key, context, draw));
    return [
      `-- Crusade Guild Hub: WoW Forever blue posts from Blizzard's forums, written by Crusade Companion on ${new Date(taken * 1000).toISOString()}.`,
      "-- Don't edit it: the app writes it again when Blizzard posts. Posts are newest first; seen = read in the app.",
      "-- body: { kind, text, level }: \"h\" heading (level 1-3), \"p\" paragraph, \"li\" list item (level = depth, 1 = top;",
      "-- a 4th value numbers it), \"quote\", \"pic\" (a picture; text = its caption), \"hr\", \"code\".",
      "-- Text is ready for a FontString: |cffffffff...|r is bold and a literal | is written ||. links = { words, url }.",
      "-- ctx names a context: the post a reply answers (reply = true) or, for any other reply, its thread's first post.",
      "-- A context's blue = true when a Blizzard employee wrote it.",
      "-- A pic block's 4th value names a texture in Data\\BluePosts\\<name>.tga, the picture in its top-left corner:",
      "-- images gives the picture's size (w, h) and the texture's (tw, th). A pic block without one shows its caption.",
      "local _, CG = ...",
      "CG.BluePostsData = {",
      `  v = ${BluePostsFile.VERSION},`,
      `  taken = ${taken},`,
      "  posts = {",
      ...lines,
      "  },",
      "  contexts = {",
      ...contextLines,
      "  },",
      "  images = {",
      ...[...shown].sort(([a], [b]) => a.localeCompare(b)).map(([key, p]) => BluePostsFile.image(key, p)),
      "  },",
      "}",
      "",
    ].join("\n");
  }

  /**
   * @param {object} post
   * @param {Map<string, object>} contexts filled in with the post's context
   * @param {{pictures: Map<string, object>, shown: Map<string, object>}} draw the textures made, and those shown
   * @returns {string}
   */
  static post(post, contexts, draw) {
    const str = BluePostsFile.str;
    const num = BluePostsFile.num;
    const text = ForumText.convert(post.cooked);
    const key = post.context ? `${post.topicId}/${post.context.postNumber}` : null;
    if (key && !contexts.has(key)) contexts.set(key, post.context);
    const reply = key ? `ctx = ${str(key)}, reply = ${post.context.replyTo === true}, ` : "";
    return [
      "    {",
      `      id = ${num(post.id)}, topic = ${num(post.topicId)}, n = ${num(post.postNumber)}, ` +
        `at = ${num(Math.floor(post.createdAt / 1000))}, seen = ${post.seen === true},`,
      `      title = ${BluePostsFile.shown(post.title)}, author = ${BluePostsFile.shown(post.author)}, ` +
        `role = ${BluePostsFile.shown(post.authorTitle)},`,
      `      url = ${str(post.url)},`,
      `      excerpt = ${BluePostsFile.shown(post.excerpt)},`,
      `      ${reply}links = ${BluePostsFile.links(text.links)},`,
      `      body = ${BluePostsFile.body(text.blocks, "      ", draw)},`,
      "    },",
    ].join("\n");
  }

  /**
   * @param {string} key
   * @param {object} context
   * @param {{pictures: Map<string, object>, shown: Map<string, object>}} draw
   * @returns {string}
   */
  static context(key, context, draw) {
    const text = ForumText.convert(context.cooked);
    return [
      `    [${BluePostsFile.str(key)}] = {`,
      `      n = ${BluePostsFile.num(context.postNumber)}, blue = ${BluePostsFile.blue(context)}, ` +
        `author = ${BluePostsFile.shown(context.author)}, role = ${BluePostsFile.shown(context.authorTitle)},`,
      `      links = ${BluePostsFile.links(text.links)},`,
      `      body = ${BluePostsFile.body(text.blocks, "      ", draw)},`,
      "    },",
    ].join("\n");
  }

  /**
   * @param {{blue?: boolean, authorTitle: string}} context
   * @returns {boolean} whether a Blizzard employee wrote it (the forum marks them as staff); contexts kept before the
   *   app read that go by the forum title only Blizzard's posts had
   */
  static blue(context) {
    return typeof context.blue === "boolean" ? context.blue : Boolean(context.authorTitle);
  }

  /**
   * @param {Array[]} blocks
   * @param {string} indent
   * @param {{pictures: Map<string, object>, shown: Map<string, object>}} draw
   * @returns {string}
   */
  static body(blocks, indent, draw) {
    if (!blocks.length) return "{}";
    const rows = blocks.map(original => {
      const [kind, ...rest] = BluePostsFile.picture(original, draw);
      const values = rest.map(value => (typeof value === "number" ? BluePostsFile.num(value) : BluePostsFile.str(value)));
      return `${indent}  { ${[BluePostsFile.str(kind), ...values].join(", ")} },`;
    });
    return ["{", ...rows, `${indent}}`].join("\n");
  }

  /**
   * @param {Array} block
   * @param {{pictures: Map<string, object>, shown: Map<string, object>}} draw
   * @returns {Array} a pic block names its texture when there is one, and is a plain caption otherwise
   */
  static picture(block, draw) {
    if (block[0] !== "pic") return block;
    const made = block[3] && draw.pictures.get(block[3]);
    if (!made) return ["pic", block[1]];
    draw.shown.set(made.key, made);
    return ["pic", block[1], 0, made.key];
  }

  /**
   * @param {string} key
   * @param {{w: number, h: number, tw: number, th: number}} picture
   * @returns {string}
   */
  static image(key, { w, h, tw, th }) {
    const num = BluePostsFile.num;
    return `    [${BluePostsFile.str(key)}] = { w = ${num(w)}, h = ${num(h)}, tw = ${num(tw)}, th = ${num(th)} },`;
  }

  /**
   * @param {object[]} posts see render
   * @returns {string[]} every picture address in the posts and their contexts
   */
  static pictureUrls(posts) {
    const urls = new Set();
    for (const post of posts) {
      for (const html of [post.cooked, post.context && post.context.cooked]) {
        if (!html) continue;
        for (const block of ForumText.convert(html).blocks) if (block[0] === "pic" && block[3]) urls.add(block[3]);
      }
    }
    return [...urls];
  }

  /**
   * @param {Array<[string, string]>} links
   * @returns {string}
   */
  static links(links) {
    if (!links.length) return "{}";
    return `{ ${links.map(([words, url]) => `{ ${BluePostsFile.str(words)}, ${BluePostsFile.str(url)} }`).join(", ")} }`;
  }

  /**
   * @param {string} text plain text for a FontString
   * @returns {string} a Lua string with the game's escape character doubled
   */
  static shown(text) {
    return BluePostsFile.str(ForumText.wow(String(text ?? "")));
  }
}

module.exports = BluePostsFile;
