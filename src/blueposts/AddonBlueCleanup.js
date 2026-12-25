const fs = require("fs");
const path = require("path");
const JsonStore = require("../JsonStore");

/**
 * Takes back what older versions of the app wrote into the addon for blue posts: the picture textures in its
 * Data/BluePosts folder and the posts in Data/BluePosts.lua. Blue posts now stay in the app.
 *
 * An addon whose .toc still lists Data\BluePosts.lua complains in game when the file is missing, so while it does the
 * file is set back to the empty one the addon ships. Once the installed addon no longer lists it, the file is deleted
 * and the cleanup is remembered as done. Until then it runs again at each start. Nothing else in the addon is touched.
 */
class AddonBlueCleanup {
  static STUB = [
    "-- Crusade Guild Hub: WoW Forever blue posts from Blizzard's forums. Empty in the release: Crusade Companion rewrites",
    "-- this file on the computer of whoever runs it, and their addon shows the posts on /reload (Modules/BluePosts.lua).",
    "local _, CG = ...",
    "CG.BluePostsData = { v = 1, taken = 0, posts = {}, contexts = {} }",
    "",
  ].join("\n");
  static PICTURE_NAME = /^[0-9a-f]{12}\.tga(\.tmp)?$/;
  static TOC_LINE = /^\s*Data[\\/]BluePosts\.lua\s*$/im;

  /**
   * @param {object} options
   * @param {string} options.file where the app remembers that the cleanup is done
   * @param {string} options.pictures the app's old list of the textures it made (blue-pictures.json)
   * @param {import("../ActivityLog")} options.log
   */
  constructor({ file, pictures, log }) {
    this.store = new JsonStore(file, () => ({}));
    this.state = { bluePostsDone: false, ...this.store.load() };
    this.pictures = new JsonStore(pictures, () => ({}));
    this.picturesFile = pictures;
    this.log = log;
  }

  /**
   * @returns {boolean}
   */
  done() {
    return this.state.bluePostsDone === true;
  }

  /**
   * @param {import("../WowFolder")} folder
   * @returns {"done"|"waiting"|"no-addon"} done once everything is gone; waiting while the addon's .toc still lists
   *   Data\BluePosts.lua; no-addon when the addon can't be found (tried again at the next start)
   */
  run(folder) {
    if (this.done()) return "done";
    if (!folder.inspect().addonFound) return "no-addon";
    const listed = AddonBlueCleanup.tocLists(folder.tocFile);
    if (listed === null) return "no-addon";
    const removed = this.removePictures(folder.bluePicturesDir);
    const fileChanged = listed ? AddonBlueCleanup.emptyPostsFile(folder.bluePostsFile)
      : AddonBlueCleanup.deletePostsFile(folder.bluePostsFile);
    if (removed || fileChanged) this.log.info("Took the blue posts out of the addon. They stay here in the app.");
    if (listed) return "waiting";
    this.state.bluePostsDone = true;
    this.store.save(this.state);
    fs.rmSync(this.picturesFile, { force: true });
    return "done";
  }

  /**
   * @param {string} toc
   * @returns {boolean|null} whether the addon's .toc lists Data\BluePosts.lua, or null when it can't be read
   */
  static tocLists(toc) {
    try {
      return AddonBlueCleanup.TOC_LINE.test(fs.readFileSync(toc, "utf8"));
    } catch {
      return null;
    }
  }

  /**
   * Deletes the textures the app made: the ones its old list names, and any other file named the way it named them.
   * The folder goes too if nothing else is left in it.
   *
   * @param {string} dir the addon's Data/BluePosts folder
   * @returns {number} how many files were deleted
   */
  removePictures(dir) {
    if (!fs.existsSync(dir)) return 0;
    const made = new Set(Object.keys(this.pictures.load().pictures || {}).map(key => `${key}.tga`));
    let removed = 0;
    for (const name of fs.readdirSync(dir)) {
      if (!made.has(name) && !AddonBlueCleanup.PICTURE_NAME.test(name)) continue;
      fs.rmSync(path.join(dir, name), { force: true });
      removed += 1;
    }
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
    return removed;
  }

  /**
   * @param {string} file
   * @returns {boolean} whether the file had posts and is now the empty one the addon ships
   */
  static emptyPostsFile(file) {
    if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") === AddonBlueCleanup.STUB) return false;
    const temp = `${file}.tmp`;
    fs.writeFileSync(temp, AddonBlueCleanup.STUB);
    fs.renameSync(temp, file);
    return true;
  }

  /**
   * @param {string} file
   * @returns {boolean} whether there was a file to delete
   */
  static deletePostsFile(file) {
    fs.rmSync(`${file}.tmp`, { force: true });
    if (!fs.existsSync(file)) return false;
    fs.rmSync(file);
    return true;
  }
}

module.exports = AddonBlueCleanup;
