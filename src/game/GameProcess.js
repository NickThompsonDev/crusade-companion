const { execFile } = require("child_process");

/**
 * Whether a program is running, from Windows' task list. Checking costs nothing on Warcraft Logs.
 */
class GameProcess {
  static GAME = "Wow.exe";
  static LAUNCHER = "Battle.net.exe";
  static TIMEOUT_MS = 15 * 1000;

  /**
   * @param {string} exe program name, e.g. Wow.exe
   * @returns {Promise<boolean>}
   */
  static async running(exe) {
    const out = await GameProcess.list(`IMAGENAME eq ${exe}`);
    return out.toLowerCase().includes(`"${exe.toLowerCase()}"`);
  }

  /**
   * @param {string} filter a tasklist filter
   * @returns {Promise<string>} the matching tasks as CSV, without a header
   */
  static list(filter) {
    return new Promise((resolve, reject) => {
      execFile("tasklist", ["/FI", filter, "/NH", "/FO", "CSV"], { windowsHide: true, timeout: GameProcess.TIMEOUT_MS },
        (error, out) => (error ? reject(error) : resolve(out)));
    });
  }
}

module.exports = GameProcess;
