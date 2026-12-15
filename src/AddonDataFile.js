const fs = require("fs");

/**
 * A data file the addon ships (empty) in its Data folder and reads on /reload. The addon imports it again whenever
 * "taken" goes up, so the file is rewritten only when its content changed, and "taken" always goes up when it is.
 * The file is written only if the installed addon has it, since an older addon wouldn't load it. Subclasses give
 * render(data, taken).
 */
class AddonDataFile {
  /**
   * @param {string} file
   */
  constructor(file) {
    this.file = file;
  }

  /**
   * @returns {boolean} whether the installed addon has the file (it ships one)
   */
  exists() {
    return fs.existsSync(this.file);
  }

  /**
   * @param {*} data
   * @param {number} [now] unix seconds
   * @returns {{written: boolean, reason: "written"|"unchanged"|"missing", at: number|null}}
   */
  write(data, now = Math.floor(Date.now() / 1000)) {
    if (!this.exists()) return { written: false, reason: "missing", at: null };
    const current = fs.readFileSync(this.file, "utf8");
    const previous = AddonDataFile.takenOf(current);
    if (previous && this.constructor.render(data, previous) === current) {
      return { written: false, reason: "unchanged", at: previous };
    }
    const taken = Math.max(now, (previous || 0) + 1);
    const temp = `${this.file}.tmp`;
    fs.writeFileSync(temp, this.constructor.render(data, taken));
    fs.renameSync(temp, this.file);
    return { written: true, reason: "written", at: taken };
  }

  /**
   * @param {string} text
   * @returns {number|null}
   */
  static takenOf(text) {
    const found = /^\s*taken = (\d+),$/m.exec(text);
    return found ? Number(found[1]) : null;
  }

  /**
   * @param {*} data
   * @param {number} taken unix seconds
   * @returns {string} the Lua file
   */
  static render(data, taken) {
    throw new Error(`${this.name} must say how its file looks (data ${typeof data}, taken ${taken}).`);
  }

  /**
   * @param {*} value
   * @returns {string} a Lua string
   */
  static str(value) {
    const escaped = String(value ?? "")
      .replace(/\\/g, "\\\\")
      .replace(/"/g, "\\\"")
      .replace(/\n/g, "\\n")
      .replace(/\r/g, "\\r")
      .replace(/[\x00-\x1f]/g, ch => `\\${ch.charCodeAt(0)}`);
    return `"${escaped}"`;
  }

  /**
   * @param {*} value
   * @returns {string} a Lua number
   */
  static num(value) {
    return Number.isFinite(value) ? String(value) : "0";
  }
}

module.exports = AddonDataFile;
