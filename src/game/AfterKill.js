/**
 * Looks up a raid's logs a while after each boss kill, once the loot has been handed out. A kill before the lookup
 * moves it back, up to 15 minutes after the first. When no log has the kill yet (the raid's logger hasn't uploaded
 * it), it looks again 5 minutes later, three looks in all. A kill while waiting to look again starts a new wait.
 */
class AfterKill {
  static MAX_WAIT_MS = 15 * 60 * 1000;
  static LOOK_AGAIN_MS = 5 * 60 * 1000;
  static TRIES = 3;

  /**
   * @param {object} options
   * @param {(kill: object, players: string[]) => Promise<"found"|"missing"|"failed">} options.lookUp
   * @param {import("../ActivityLog")} options.log
   * @param {() => number} options.grace how long to wait after a kill (ms)
   * @param {number} [options.maxWait]
   * @param {number} [options.lookAgain]
   */
  constructor({ lookUp, log, grace, maxWait = AfterKill.MAX_WAIT_MS, lookAgain = AfterKill.LOOK_AGAIN_MS }) {
    this.lookUpKill = lookUp;
    this.log = log;
    this.grace = grace;
    this.maxWait = maxWait;
    this.lookAgain = lookAgain;
    this.batch = null;
  }

  /**
   * @param {number} ms
   * @returns {string} the local time, e.g. 9:46 PM
   */
  static clock(ms) {
    return new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }

  /**
   * @param {{encounter: number, boss: string, players: string[], seen: number}} kill
   */
  add(kill) {
    if (!this.batch || this.batch.tries > 0) this.batch = this.fresh(this.batch);
    const batch = this.batch;
    batch.kills.push(kill);
    kill.players.forEach(name => batch.players.add(name));
    const due = Math.min(kill.seen + this.grace(), batch.kills[0].seen + this.maxWait);
    this.wait(batch, due);
    const seen = `${kill.players.length} player${kill.players.length === 1 ? "" : "s"} seen`;
    this.log.info(`${kill.boss} down (${seen}). Looking up the raid's logs at ${AfterKill.clock(due)}.`);
  }

  /**
   * A new wait. One that replaces a wait to look again keeps its players, who are most likely the same raid.
   *
   * @param {object|null} earlier
   * @returns {object}
   */
  fresh(earlier) {
    if (earlier) clearTimeout(earlier.timer);
    return { kills: [], players: new Set(earlier ? earlier.players : []), tries: 0, timer: null, due: 0 };
  }

  cancel() {
    if (this.batch) clearTimeout(this.batch.timer);
    this.batch = null;
  }

  /**
   * @param {object} batch
   * @param {number} due
   */
  wait(batch, due) {
    clearTimeout(batch.timer);
    batch.due = due;
    batch.timer = setTimeout(() => this.lookUp(batch), Math.max(0, due - Date.now()));
  }

  /**
   * @param {object} batch
   */
  async lookUp(batch) {
    if (this.batch === batch) this.batch = null;
    batch.tries += 1;
    const kill = batch.kills[batch.kills.length - 1];
    const outcome = await this.lookUpKill(kill, [...batch.players]);
    if (outcome !== "missing" || this.batch) return;
    if (batch.tries >= AfterKill.TRIES) {
      this.log.info(`Still no log with the ${kill.boss} kill after ${AfterKill.TRIES} looks. ` +
        "The next kill or game start picks it up.");
      return;
    }
    this.batch = batch;
    this.wait(batch, Date.now() + this.lookAgain);
    this.log.info(`Looking again at ${AfterKill.clock(batch.due)}.`);
  }

  /**
   * @returns {{boss: string, due: number, tries: number}|null} the lookup waiting, for the window
   */
  pending() {
    if (!this.batch) return null;
    return { boss: this.batch.kills[this.batch.kills.length - 1].boss, due: this.batch.due, tries: this.batch.tries };
  }
}

module.exports = AfterKill;
