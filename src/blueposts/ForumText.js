const BlueTracker = require("./BlueTracker");

/**
 * A forum post as the game can show it. The game has no HTML, so the post becomes a list of blocks, each one line or
 * paragraph: ["h", text, level], ["p", text], ["li", text, depth, number?], ["quote", text], ["pic", caption, 0, url?],
 * ["hr"] and ["code", text]. Text is ready for a FontString: bold is |cffffffff...|r and a literal | is written ||.
 * Links keep their words in the text and are listed apart, since the game can't open a browser. A picture keeps its
 * address, so the app can fetch it for the addon; videos have no url and stay a caption.
 */
class ForumText {
  static BOLD = "|cffffffff";
  static VOID = new Set(["br", "img", "hr", "input", "meta", "link", "source", "wbr", "area", "col", "embed", "param",
    "track"]);
  static SKIP = new Set(["script", "style", "svg", "iframe", "noscript", "template", "button", "video", "audio",
    "object", "head", "title", "select", "textarea", "form"]);
  static BREAKS = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "ul", "ol", "pre", "blockquote", "aside",
    "div", "table", "tr", "details", "summary", "figure", "figcaption", "dl", "dt", "dd"]);
  static SKIP_CLASSES = ["meta", "quote-controls", "onebox-metadata", "cooked-date"];
  static UNNAMED_PICTURE = /^(image|img|screenshot|untitled|picture|photo)?\s*(\(\d+\))?$|\.(png|jpe?g|gif|webp)$/i;
  static ENTITIES = Object.freeze({ amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", hellip: "…",
    rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", ndash: "–", mdash: "—", bull: "•", middot: "·", times: "×",
    copy: "©", reg: "®", trade: "™", deg: "°" });

  constructor() {
    this.blocks = [];
    this.links = [];
    this.parts = [];
    this.lists = [];
    this.items = [];
    this.open = [];
    this.quote = 0;
    this.pre = 0;
    this.bold = 0;
    this.heading = 0;
    this.skip = 0;
    this.link = null;
  }

  /**
   * @param {string} html a post as the forum gives it ("cooked")
   * @returns {{blocks: Array[], links: Array<[string, string]>}}
   */
  static convert(html) {
    return new ForumText().read(String(html || ""));
  }

  /**
   * @param {string} html
   * @returns {{blocks: Array[], links: Array<[string, string]>}}
   */
  read(html) {
    const tokens = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:"[^"]*"|'[^']*'|[^'">])*)>|([^<]+|<)/g;
    for (const [, closing, name, attributes, text] of html.matchAll(tokens)) {
      if (text !== undefined) this.text(text);
      else if (name && closing) this.close(name.toLowerCase());
      else if (name) this.start(name.toLowerCase(), ForumText.attributes(attributes || ""));
    }
    this.flush();
    return { blocks: this.blocks, links: this.links };
  }

  /**
   * @param {string} tag
   * @param {Object<string, string>} attrs
   */
  start(tag, attrs) {
    const classes = (attrs.class || "").split(/\s+/);
    const skipped = this.skip > 0 || ForumText.SKIP.has(tag) || ForumText.SKIP_CLASSES.some(c => classes.includes(c));
    if (ForumText.VOID.has(tag)) {
      if (!skipped) this.empty(tag, attrs, classes);
      return;
    }
    this.open.push({ tag, skipped, attrs, classes });
    if (skipped) {
      this.skip++;
      return;
    }
    if (ForumText.BREAKS.has(tag)) this.flush();
    if (tag === "ul" || tag === "ol") this.lists.push({ ordered: tag === "ol", count: Number(attrs.start || 1) - 1 });
    if (tag === "li") this.startItem();
    if (tag === "blockquote" || tag === "aside") this.quote++;
    if (tag === "pre") this.pre++;
    if (tag === "strong" || tag === "b") this.bold++;
    if (/^h[1-6]$/.test(tag)) this.heading = Number(tag[1]);
    if (tag === "td" || tag === "th") this.cell();
    if (tag === "a") this.startLink(attrs, classes);
    if (classes.includes("youtube-onebox")) this.video(attrs);
  }

  /**
   * @param {string} tag
   */
  close(tag) {
    const at = this.open.map(entry => entry.tag).lastIndexOf(tag);
    if (at < 0) return;
    while (this.open.length > at) this.end(this.open.pop());
  }

  /**
   * @param {{tag: string, skipped: boolean}} entry
   */
  end({ tag, skipped }) {
    if (skipped) {
      this.skip--;
      return;
    }
    if (tag === "a") this.endLink();
    if (ForumText.BREAKS.has(tag)) this.flush();
    if (tag === "ul" || tag === "ol") this.lists.pop();
    if (tag === "li") this.items.pop();
    if (tag === "blockquote" || tag === "aside") this.quote--;
    if (tag === "pre") this.pre--;
    if (tag === "strong" || tag === "b") this.bold--;
    if (/^h[1-6]$/.test(tag)) this.heading = 0;
  }

  /**
   * @param {string} tag
   * @param {Object<string, string>} attrs
   * @param {string[]} classes
   */
  empty(tag, attrs, classes) {
    if (tag === "br") this.parts.push({ text: "\n", bold: false });
    if (tag === "hr") {
      this.flush();
      this.blocks.push(["hr"]);
    }
    if (tag === "img") this.picture(attrs, classes);
  }

  startItem() {
    const list = this.lists[this.lists.length - 1];
    const number = list && list.ordered ? ++list.count : null;
    this.items.push({ depth: Math.max(1, this.lists.length), number, shown: false });
  }

  cell() {
    if (this.parts.some(part => part.text.trim())) this.parts.push({ text: "  ·  ", bold: false });
  }

  /**
   * @param {Object<string, string>} attrs
   * @param {string[]} classes
   */
  startLink(attrs, classes) {
    const href = attrs.href || "";
    const own = ["lightbox", "anchor", "mention", "hashtag", "hashtag-cooked", "video-thumbnail"];
    const url = href.startsWith("#") || own.some(c => classes.includes(c)) ? null : ForumText.webPage(href);
    this.link = url ? { url, from: this.parts.length } : null;
  }

  endLink() {
    if (!this.link) return;
    const words = ForumText.plain(this.parts.slice(this.link.from).map(part => part.text).join(""));
    if (words) this.addLink(words, this.link.url);
    this.link = null;
  }

  /**
   * @param {string} words
   * @param {string} url
   */
  addLink(words, url) {
    if (!this.links.some(([, known]) => known === url)) this.links.push([ForumText.wow(words), url]);
  }

  /**
   * @param {Object<string, string>} attrs
   */
  video(attrs) {
    const title = ForumText.decode(attrs["data-video-title"] || "").trim();
    const url = attrs["data-video-id"] ? `https://www.youtube.com/watch?v=${attrs["data-video-id"]}` : null;
    this.flush();
    this.blocks.push(["pic", ForumText.wow(title ? `Video: ${title}` : "Video")]);
    if (url) this.addLink(title || "Video", url);
  }

  /**
   * @param {Object<string, string>} attrs
   * @param {string[]} classes
   */
  picture(attrs, classes) {
    if (["emoji", "avatar", "youtube-thumbnail", "site-icon"].some(c => classes.includes(c))) return;
    const alt = ForumText.decode(attrs.alt || attrs.title || "").trim();
    const caption = ForumText.UNNAMED_PICTURE.test(alt) ? "Picture" : ForumText.wow(alt);
    const url = ForumText.webPage(attrs.src || "");
    this.flush();
    this.blocks.push(url ? ["pic", caption, 0, url] : ["pic", caption]);
  }

  /**
   * @param {string} raw
   */
  text(raw) {
    if (this.skip > 0) return;
    const decoded = ForumText.decode(raw).replace(/[​-‍﻿]/g, "");
    const text = this.pre > 0 ? decoded : decoded.replace(/\s+/g, " ");
    if (text) this.parts.push({ text: ForumText.wow(text), bold: this.bold > 0 });
  }

  flush() {
    const parts = this.parts;
    this.parts = [];
    if (this.link) this.link.from = 0;
    const plain = ForumText.lines(parts.map(part => part.text).join(""), this.pre > 0);
    if (!plain) return;
    if (this.pre > 0) {
      this.blocks.push(["code", plain]);
      return;
    }
    if (this.heading) {
      this.blocks.push(["h", plain, Math.min(this.heading, 3)]);
      return;
    }
    const allBold = parts.every(part => part.bold || !part.text.trim());
    const item = this.items[this.items.length - 1];
    if (item) {
      this.blocks.push(ForumText.item(ForumText.styled(parts), item));
      return;
    }
    if (this.quote > 0) {
      this.blocks.push(["quote", ForumText.styled(parts)]);
      return;
    }
    this.blocks.push(allBold ? ["h", plain, 3] : ["p", ForumText.styled(parts)]);
  }

  /**
   * @param {string} text
   * @param {{depth: number, number: number|null, shown: boolean}} item
   * @returns {Array}
   */
  static item(text, item) {
    const block = ["li", text, item.depth];
    if (item.number !== null && !item.shown) block.push(item.number);
    item.shown = true;
    return block;
  }

  /**
   * @param {Array<{text: string, bold: boolean}>} parts
   * @returns {string} the text with bold runs coloured
   */
  static styled(parts) {
    let out = "";
    let inBold = false;
    for (const part of parts) {
      if (part.bold !== inBold && part.text.trim()) {
        out += part.bold ? ForumText.BOLD : "|r";
        inBold = part.bold;
      }
      out += part.text;
    }
    if (inBold) out += "|r";
    return ForumText.lines(out.replace(/(\|cffffffff)(\s+)/g, "$2$1").replace(/(\s+)\|r/g, "|r$1"), false);
  }

  /**
   * @param {string} text
   * @param {boolean} keepSpaces
   * @returns {string} the text without blank lines or spaces at either end
   */
  static lines(text, keepSpaces) {
    const lines = text.split("\n").map(line => (keepSpaces ? line.replace(/\s+$/, "") : line.trim()));
    while (lines.length && !lines[0].trim()) lines.shift();
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    return lines.join("\n");
  }

  /**
   * @param {string} text
   * @returns {string} the text with the game's escape character doubled, so it shows as itself
   */
  static wow(text) {
    return text.replace(/\|/g, "||");
  }

  /**
   * @param {string} text FontString text
   * @returns {string} the words alone
   */
  static plain(text) {
    return text.replace(/\|cffffffff|\|r/g, "").replace(/\|\|/g, "|").replace(/\s+/g, " ").trim();
  }

  /**
   * @param {string} text
   * @returns {string} the text with HTML entities replaced
   */
  static decode(text) {
    return text
      .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
      .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
      .replace(/&([a-z]+);/gi, (whole, name) => ForumText.ENTITIES[name.toLowerCase()] ?? whole);
  }

  /**
   * @param {string} text the inside of a start tag
   * @returns {Object<string, string>}
   */
  static attributes(text) {
    const attrs = {};
    for (const [, name, double, single, bare] of text.matchAll(/([^\s=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
      attrs[name.toLowerCase()] = ForumText.decode(double ?? single ?? bare ?? "");
    }
    return attrs;
  }

  /**
   * @param {string} value
   * @returns {string|null} an https address, with forum-relative links made whole
   */
  static webPage(value) {
    try {
      const url = new URL(value, `${BlueTracker.BASE}/`);
      return url.protocol === "https:" ? url.href : null;
    } catch {
      return null;
    }
  }
}

module.exports = ForumText;
