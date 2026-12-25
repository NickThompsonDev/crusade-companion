const fs = require("fs");
const path = require("path");

/**
 * The WoW Forever install (the _forever_ folder) and the Crusade addon inside it.
 */
class WowFolder {
  static ADDON = "CrusadeGuildAddon";
  static FOREVER = "_forever_";
  static PLACES = ["World of Warcraft", "Program Files (x86)\\World of Warcraft", "Program Files\\World of Warcraft",
    "Games\\World of Warcraft", "Battle.net\\World of Warcraft"];

  /**
   * @param {string|null} root the _forever_ folder
   */
  constructor(root) {
    this.root = root;
  }

  get addonDir() {
    return path.join(this.root, "Interface", "AddOns", WowFolder.ADDON);
  }

  get recipesFile() {
    return path.join(this.addonDir, "Data", "Recipes.lua");
  }

  get armoryFile() {
    return path.join(this.addonDir, "Data", "Armory.lua");
  }

  get warcraftLogsFile() {
    return path.join(this.addonDir, "Data", "WarcraftLogs.lua");
  }

  /**
   * @returns {string} the blue posts file versions before 0.2.4 wrote, now only cleaned up (see AddonBlueCleanup)
   */
  get bluePostsFile() {
    return path.join(this.addonDir, "Data", "BluePosts.lua");
  }

  /**
   * @returns {string} the folder of blue post pictures versions before 0.2.4 made, now only cleaned up
   */
  get bluePicturesDir() {
    return path.join(this.addonDir, "Data", "BluePosts");
  }

  get tocFile() {
    return path.join(this.addonDir, `${WowFolder.ADDON}.toc`);
  }

  /**
   * @returns {string|null} where the game writes its combat logs
   */
  get logsDir() {
    return this.root ? path.join(this.root, "Logs") : null;
  }

  get gameExe() {
    return path.join(this.root, "Wow.exe");
  }

  /**
   * @returns {{root: string|null, found: boolean, addonFound: boolean, addonVersion: string|null,
   *   armoryReady: boolean, logsReady: boolean}} what's there, for Settings and the overview
   */
  inspect() {
    const found = Boolean(this.root) && fs.existsSync(this.root);
    const addonFound = found && fs.existsSync(this.recipesFile);
    return {
      root: this.root,
      found,
      addonFound,
      addonVersion: addonFound ? this.addonVersion() : null,
      armoryReady: addonFound && fs.existsSync(this.armoryFile),
      logsReady: addonFound && fs.existsSync(this.warcraftLogsFile),
    };
  }

  /**
   * @returns {string|null}
   */
  addonVersion() {
    try {
      const m = /^## Version:\s*(\S+)/m.exec(fs.readFileSync(this.tocFile, "utf8"));
      return m ? m[1] : null;
    } catch {
      return null;
    }
  }

  /**
   * Accepts the folder someone picked: the _forever_ folder itself, the World of Warcraft folder above it, or
   * anything inside _forever_ (such as the addon's own folder).
   *
   * @param {string} picked
   * @returns {string|null} the _forever_ folder, or null when the pick isn't inside a WoW Forever install
   */
  static resolve(picked) {
    const parts = path.resolve(picked).split(path.sep);
    const at = parts.lastIndexOf(WowFolder.FOREVER);
    if (at >= 0) return parts.slice(0, at + 1).join(path.sep);
    const inside = path.join(picked, WowFolder.FOREVER);
    return fs.existsSync(inside) ? inside : null;
  }

  /**
   * @returns {string|null} the first _forever_ folder with the addon in a usual install place, on any drive
   */
  static detect() {
    for (const drive of "CDEFGHIJKLMNOPQRSTUVWXYZ") {
      if (!fs.existsSync(`${drive}:\\`)) continue;
      for (const place of WowFolder.PLACES) {
        const root = path.join(`${drive}:\\`, place, WowFolder.FOREVER);
        if (new WowFolder(root).inspect().addonFound) return root;
      }
    }
    return null;
  }
}

module.exports = WowFolder;
