const fs = require("fs");
const path = require("path");
const { EventEmitter } = require("events");

/**
 * What the app has done, newest last: shown in the window and kept in a log file for troubleshooting.
 */
class ActivityLog extends EventEmitter {
  /**
   * @param {string} file
   * @param {number} [limit] how many entries the window shows
   */
  constructor(file, limit = 200) {
    super();
    this.file = file;
    this.limit = limit;
    this.entries = [];
  }

  /**
   * @param {"info"|"warn"|"error"} level
   * @param {string} text
   */
  add(level, text) {
    const entry = { time: Date.now(), level, text };
    this.entries.push(entry);
    if (this.entries.length > this.limit) this.entries.shift();
    this.append(entry);
    this.emit("entry", entry);
  }

  info(text) {
    this.add("info", text);
  }

  warn(text) {
    this.add("warn", text);
  }

  error(text) {
    this.add("error", text);
  }

  /**
   * @returns {object[]}
   */
  recent() {
    return [...this.entries];
  }

  /**
   * @param {{time: number, level: string, text: string}} entry
   */
  append(entry) {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.appendFileSync(this.file, `${new Date(entry.time).toISOString()} ${entry.level} ${entry.text}\n`);
    } catch {
      return;
    }
  }
}

module.exports = ActivityLog;
