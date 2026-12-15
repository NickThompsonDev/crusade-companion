const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const BlueTracker = require("./BlueTracker");
const JsonStore = require("../JsonStore");
const TgaPicture = require("./TgaPicture");

/**
 * The blue posts' pictures as textures in the addon's Data/BluePosts folder, so the addon's reader can draw them.
 * Each picture is one file, named after its address, whichever posts show it. A file is made once, made again if it
 * goes missing (an addon update can empty the folder), and deleted when no post shows it any more. A picture that
 * can't be had is tried again after a few hours; until then the addon shows its caption.
 */
class BluePictures {
  static MAX_WIDTH = 512;
  static MAX_HEIGHT = 512;
  static MAX_BYTES = 10 * 1024 * 1024;
  static TIMEOUT_MS = 20 * 1000;
  static RETRY_MS = 6 * 60 * 60 * 1000;
  static FILE_NAME = /^[0-9a-f]{12}\.tga$/;

  /**
   * @param {object} options
   * @param {string} options.file what's been made, and what failed when
   * @param {import("./PictureDecoder")|null} options.decoder null when pictures can't be read (no Electron)
   * @param {import("../ActivityLog")} options.log
   * @param {typeof fetch} [options.fetchImpl]
   */
  constructor({ file, decoder, log, fetchImpl = fetch }) {
    this.store = new JsonStore(file, () => ({}));
    this.state = { pictures: {}, failed: {}, ...this.store.load() };
    this.decoder = decoder;
    this.log = log;
    this.fetchImpl = fetchImpl;
  }

  /**
   * @param {string} url
   * @returns {string} the picture's file name, without .tga
   */
  static key(url) {
    return crypto.createHash("sha1").update(url).digest("hex").slice(0, 12);
  }

  /**
   * @param {string} dir the addon's Data/BluePosts folder
   * @param {string[]} urls every picture the posts show
   * @returns {Promise<Map<string, {key: string, w: number, h: number, tw: number, th: number}>>} the pictures the
   *   folder has, by address
   */
  async sync(dir, urls) {
    const ready = new Map();
    if (!this.decoder) return ready;
    for (const url of new Set(urls)) {
      const picture = await this.ensure(dir, url);
      if (picture) ready.set(url, picture);
    }
    this.clean(dir, urls);
    this.store.save(this.state);
    return ready;
  }

  /**
   * @param {string} dir
   * @param {string} url
   * @returns {Promise<object|null>}
   */
  async ensure(dir, url) {
    const key = BluePictures.key(url);
    const known = this.state.pictures[key];
    if (known && known.url === url && fs.existsSync(path.join(dir, `${key}.tga`))) return BluePictures.entry(key, known);
    const failedAt = this.state.failed[url];
    if (failedAt && Date.now() - failedAt < BluePictures.RETRY_MS) return null;
    try {
      const picture = this.decoder.decode(await this.download(url), BluePictures.MAX_WIDTH, BluePictures.MAX_HEIGHT);
      const tga = TgaPicture.encode(picture);
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${key}.tga`);
      fs.writeFileSync(`${file}.tmp`, tga.data);
      fs.renameSync(`${file}.tmp`, file);
      this.state.pictures[key] = { url, w: picture.width, h: picture.height, tw: tga.canvasWidth, th: tga.canvasHeight };
      delete this.state.failed[url];
      return BluePictures.entry(key, this.state.pictures[key]);
    } catch (error) {
      if (!failedAt) this.log.warn(`Couldn't get a blue post picture (${error.message}); the addon shows its caption.`);
      this.state.failed[url] = Date.now();
      return null;
    }
  }

  /**
   * @param {string} url
   * @returns {Promise<Buffer>}
   */
  async download(url) {
    if (!url.startsWith("https://")) throw new Error("its address isn't https");
    const res = await this.fetchImpl(url, {
      headers: { "User-Agent": BlueTracker.USER_AGENT },
      signal: AbortSignal.timeout(BluePictures.TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`the server answered ${res.status}`);
    const data = Buffer.from(await res.arrayBuffer());
    if (data.length > BluePictures.MAX_BYTES) throw new Error("it's larger than 10 MB");
    return data;
  }

  /**
   * Deletes the folder's pictures that no post shows any more, and forgets them.
   *
   * @param {string} dir
   * @param {string[]} urls
   */
  clean(dir, urls) {
    const keys = new Set(urls.map(url => BluePictures.key(url)));
    for (const key of Object.keys(this.state.pictures)) if (!keys.has(key)) delete this.state.pictures[key];
    for (const url of Object.keys(this.state.failed)) if (!urls.includes(url)) delete this.state.failed[url];
    if (!fs.existsSync(dir)) return;
    for (const name of fs.readdirSync(dir)) {
      if (BluePictures.FILE_NAME.test(name) && !keys.has(name.slice(0, 12))) fs.unlinkSync(path.join(dir, name));
    }
  }

  /**
   * @param {string} key
   * @param {{w: number, h: number, tw: number, th: number}} known
   * @returns {{key: string, w: number, h: number, tw: number, th: number}}
   */
  static entry(key, { w, h, tw, th }) {
    return { key, w, h, tw, th };
  }
}

module.exports = BluePictures;
