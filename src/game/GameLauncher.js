const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const GameProcess = require("./GameProcess");

/**
 * Starts WoW Forever the way Battle.net does, which needs Battle.net open and signed in. When it isn't open, this
 * opens it, for the person to press Play.
 */
class GameLauncher {
  static GAME_ARGS = Object.freeze(["-launcherlogin", "-uid", "wowf"]);
  static LAUNCHER_PLACES = ["Battle.net", "Program Files (x86)\\Battle.net", "Program Files\\Battle.net"];

  /**
   * @param {object} options
   * @param {() => import("../WowFolder")} options.folder
   * @param {import("../ActivityLog")} options.log
   * @param {(exe: string) => Promise<boolean>} [options.running]
   * @param {typeof spawn} [options.spawnImpl]
   * @param {() => string|null} [options.findLauncher]
   */
  constructor({ folder, log, running = GameProcess.running, spawnImpl = spawn,
    findLauncher = GameLauncher.findLauncher }) {
    this.folder = folder;
    this.log = log;
    this.running = running;
    this.spawn = spawnImpl;
    this.findLauncher = findLauncher;
  }

  /**
   * @returns {string|null} Battle.net.exe in a usual install place, on any drive
   */
  static findLauncher() {
    for (const drive of "CDEFGHIJKLMNOPQRSTUVWXYZ") {
      if (!fs.existsSync(`${drive}:\\`)) continue;
      for (const place of GameLauncher.LAUNCHER_PLACES) {
        const exe = path.join(`${drive}:\\`, place, GameProcess.LAUNCHER);
        if (fs.existsSync(exe)) return exe;
      }
    }
    return null;
  }

  /**
   * @returns {Promise<"running"|"started"|"launcher"|"failed">}
   */
  async play() {
    if (await this.running(GameProcess.GAME)) {
      this.log.info("WoW Forever is already running.");
      return "running";
    }
    const folder = this.folder();
    if (!folder.inspect().found) {
      this.log.warn("Choose your WoW Forever folder in Settings, so the app can start the game.");
      return "failed";
    }
    if (await this.running(GameProcess.LAUNCHER)) {
      this.detached(folder.gameExe, [...GameLauncher.GAME_ARGS], folder.root);
      this.log.info("Started WoW Forever.");
      return "started";
    }
    const launcher = this.findLauncher();
    if (!launcher) {
      this.log.warn("Couldn't find the Battle.net app. Start WoW Forever from Battle.net.");
      return "failed";
    }
    this.detached(launcher, [], path.dirname(launcher));
    this.log.info("Battle.net was closed, so it was opened: press Play on WoW Forever.");
    return "launcher";
  }

  /**
   * @param {string} exe
   * @param {string[]} args
   * @param {string} cwd
   */
  detached(exe, args, cwd) {
    const child = this.spawn(exe, args, { cwd, detached: true, stdio: "ignore" });
    child.on("error", error => this.log.error(`Couldn't start ${path.basename(exe)}: ${error.message}`));
    child.unref();
  }
}

module.exports = GameLauncher;
