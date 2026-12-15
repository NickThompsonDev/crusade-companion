const fs = require("fs");
const path = require("path");
const { StringDecoder } = require("string_decoder");

/**
 * Follows the newest combat log in the game's Logs folder. A log already there when following starts is read from its
 * end (what's in it happened before); one that appears later is read from its start.
 */
class CombatLogTail {
  static FILE = /^WoWCombatLog.*\.txt$/i;
  static MAX_READ = 32 * 1024 * 1024;

  /**
   * @param {string} dir the game's Logs folder
   */
  constructor(dir) {
    this.dir = dir;
    this.file = null;
    this.offset = 0;
    this.looked = false;
    this.rest = "";
    this.decoder = new StringDecoder("utf8");
  }

  /**
   * @returns {{file: string, size: number, changed: number}|null}
   */
  newest() {
    if (!fs.existsSync(this.dir)) return null;
    return fs.readdirSync(this.dir)
      .filter(name => CombatLogTail.FILE.test(name))
      .map(name => {
        const file = path.join(this.dir, name);
        const stat = fs.statSync(file);
        return { file, size: stat.size, changed: stat.mtimeMs };
      })
      .sort((a, b) => b.changed - a.changed)[0] || null;
  }

  /**
   * @returns {string[]} the whole lines written since the last call
   */
  lines() {
    const latest = this.newest();
    const firstLook = !this.looked;
    this.looked = true;
    if (!latest) return [];
    if (latest.file !== this.file) this.follow(latest.file, firstLook ? latest.size : 0);
    if (latest.size < this.offset) this.follow(latest.file, 0);
    const length = Math.min(latest.size - this.offset, CombatLogTail.MAX_READ);
    if (length <= 0) return [];
    const buffer = Buffer.alloc(length);
    const fd = fs.openSync(this.file, "r");
    try {
      fs.readSync(fd, buffer, 0, length, this.offset);
    } finally {
      fs.closeSync(fd);
    }
    this.offset += length;
    const parts = (this.rest + this.decoder.write(buffer)).split("\n");
    this.rest = parts.pop();
    return parts;
  }

  /**
   * @param {string} file
   * @param {number} offset
   */
  follow(file, offset) {
    this.file = file;
    this.offset = offset;
    this.rest = "";
    this.decoder = new StringDecoder("utf8");
  }
}

module.exports = CombatLogTail;
