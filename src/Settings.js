const JsonStore = require("./JsonStore");

/**
 * The person's choices: where WoW Forever is installed, how often to sync, and how the app runs. The guild is Crusade
 * on both sites: "crusade" on the Armory, 833359 on Warcraft Logs.
 */
class Settings {
  static DEFAULTS = Object.freeze({
    wowFolder: null,
    guild: "crusade",
    region: "us",
    wclGuild: 833359,
    autoSyncHours: 6,
    watchGame: true,
    killGraceMinutes: 5,
    notifyKills: true,
    keepInTray: true,
    startWithWindows: false,
  });

  /**
   * @param {string} file
   */
  constructor(file) {
    this.store = new JsonStore(file, () => ({}));
    this.values = { ...Settings.DEFAULTS, ...Settings.known(this.store.load()) };
  }

  /**
   * @param {object} saved
   * @returns {object} the saved settings this version still has, so ones it dropped (such as blueToAddon) are forgotten
   */
  static known(saved) {
    return Object.fromEntries(Object.entries(saved).filter(([key]) => key in Settings.DEFAULTS));
  }

  /**
   * @param {keyof Settings.DEFAULTS} key
   */
  get(key) {
    return this.values[key];
  }

  /**
   * @param {object} patch only known settings are kept
   * @returns {object} all settings after the change
   */
  update(patch) {
    for (const key of Object.keys(patch)) {
      if (key in Settings.DEFAULTS) this.values[key] = patch[key];
    }
    this.store.save(this.values);
    return this.all();
  }

  /**
   * @returns {object}
   */
  all() {
    return { ...this.values };
  }
}

module.exports = Settings;
