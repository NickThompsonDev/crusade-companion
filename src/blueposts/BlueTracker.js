/**
 * Blizzard's US World of Warcraft forums, read without signing in. The forums keep a list of every post by a Blizzard
 * employee (the "blizzard-tracker" group), and each post's full text is public. WoW Forever has its own forum section
 * with subsections (general discussion, bug reports), so the tracker's posts are filtered to those.
 */
class BlueTracker {
  static BASE = "https://us.forums.blizzard.com/en/wow";
  static FOREVER = 346;
  static USER_AGENT = "Mozilla/5.0 (compatible; CrusadeCompanion)";

  /**
   * @param {object} [options]
   * @param {typeof fetch} [options.fetchImpl]
   */
  constructor({ fetchImpl = fetch } = {}) {
    this.fetch = fetchImpl;
  }

  /**
   * @param {string} path
   * @returns {Promise<object>}
   */
  async json(path) {
    const res = await this.fetch(BlueTracker.BASE + path, {
      headers: { Accept: "application/json", "User-Agent": BlueTracker.USER_AGENT },
    });
    if (!res.ok) throw new Error(`The Blizzard forums answered ${res.status}.`);
    return res.json();
  }

  /**
   * @returns {Promise<number[]>} the WoW Forever section and its subsections
   */
  async foreverCategories() {
    const body = await this.json("/categories.json?include_subcategories=true");
    const ids = [BlueTracker.FOREVER];
    for (const category of body.category_list.categories) {
      for (const sub of category.subcategory_list || []) {
        if (sub.parent_category_id === BlueTracker.FOREVER) ids.push(sub.id);
      }
    }
    return ids;
  }

  /**
   * @returns {Promise<object[]>} the latest Blizzard employee posts across the forums, newest first
   */
  async bluePosts() {
    return (await this.json("/groups/blizzard-tracker/posts.json")).posts || [];
  }

  /**
   * @param {number} id
   * @returns {Promise<{cooked: string}>} the post with its full text as the forum shows it (HTML)
   */
  async post(id) {
    return this.json(`/posts/${Number(id)}.json`);
  }

  /**
   * @param {number} topicId
   * @param {number} number the post's place in its thread
   * @returns {Promise<{cooked: string, name: string, username: string, user_title: string}>}
   */
  async postInThread(topicId, number) {
    return this.json(`/posts/by_number/${Number(topicId)}/${Number(number)}.json`);
  }

  /**
   * @param {{topic_slug: string, topic_id: number, post_number: number}} listed
   * @returns {string} the post's place in its thread on the forums
   */
  static threadUrl(listed) {
    return `${BlueTracker.BASE}/t/${encodeURIComponent(listed.topic_slug || "topic")}/${Number(listed.topic_id)}/` +
      `${Number(listed.post_number) || 1}`;
  }
}

module.exports = BlueTracker;
