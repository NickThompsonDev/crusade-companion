const fs = require("fs");
const path = require("path");

/**
 * A JSON file the app keeps its own data in. Writes go to a temporary file first, so a crash mid-write never leaves
 * half a file behind.
 */
class JsonStore {
  /**
   * @param {string} file
   * @param {() => object} fallback what to start with when the file doesn't exist or can't be read
   */
  constructor(file, fallback) {
    this.file = file;
    this.fallback = fallback;
  }

  /**
   * @returns {object}
   */
  load() {
    try {
      return JSON.parse(fs.readFileSync(this.file, "utf8"));
    } catch {
      return this.fallback();
    }
  }

  /**
   * @param {object} data
   */
  save(data) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(data, null, 1));
    fs.renameSync(temp, this.file);
  }
}

module.exports = JsonStore;
