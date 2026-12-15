/**
 * Runs async work over a list, a few items at a time.
 */
class Pool {
  /**
   * @template T
   * @param {T[]} items
   * @param {number} concurrency how many run at once
   * @param {(item: T) => Promise<void>} work
   */
  static async run(items, concurrency, work) {
    let next = 0;
    const worker = async () => {
      while (next < items.length) await work(items[next++]);
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  }
}

module.exports = Pool;
