/**
 * Raised when Battle.net refuses the keys or a request can't be completed.
 */
class BattleNetError extends Error {
  /**
   * @param {string} message what went wrong, worded for the person running the app
   * @param {number} [status] the HTTP status, when there was one
   */
  constructor(message, status) {
    super(message);
    this.name = "BattleNetError";
    this.status = status;
  }
}

/**
 * Blizzard's Battle.net API for WoW Forever. It signs in with the app's own client keys (client credentials) and
 * reads the profile-forever namespace. Forever has no realms, so a character is addressed by its "first-surname"
 * slug alone and the guild by its name.
 */
class BattleNetClient {
  static TOKEN_URL = "https://oauth.battle.net/token";
  static RETRIES = 3;

  /**
   * @param {object} options
   * @param {string} options.clientId
   * @param {string} options.clientSecret
   * @param {string} [options.region] "us" or "eu"
   * @param {typeof fetch} [options.fetchImpl]
   * @param {(ms: number) => Promise<void>} [options.wait]
   */
  constructor({ clientId, clientSecret, region = "us", fetchImpl = fetch, wait = BattleNetClient.sleep }) {
    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.region = region;
    this.fetch = fetchImpl;
    this.wait = wait;
    this.cachedToken = null;
  }

  /**
   * @param {number} ms
   * @returns {Promise<void>}
   */
  static sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * @returns {string} the namespace Forever's characters and guilds live in
   */
  get namespace() {
    return `profile-forever-${this.region}`;
  }

  /**
   * @returns {string} the namespace Forever's game data (recipes, items, spells) lives in
   */
  get staticNamespace() {
    return `static-forever-${this.region}`;
  }

  /**
   * @returns {Promise<string>} an access token, reused until shortly before it expires
   */
  async token() {
    if (this.cachedToken && this.cachedToken.expires > Date.now() + 60000) return this.cachedToken.value;
    const credentials = Buffer.from(`${this.clientId}:${this.clientSecret}`).toString("base64");
    const res = await this.fetch(BattleNetClient.TOKEN_URL, {
      method: "POST",
      headers: { Authorization: `Basic ${credentials}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: "grant_type=client_credentials",
    });
    if (res.status === 401 || res.status === 400) {
      throw new BattleNetError("Battle.net didn't accept these API keys. Check the client ID and secret.", res.status);
    }
    if (!res.ok) throw new BattleNetError(`Battle.net sign-in failed (${res.status}).`, res.status);
    const body = await res.json();
    this.cachedToken = { value: body.access_token, expires: Date.now() + body.expires_in * 1000 };
    return this.cachedToken.value;
  }

  /**
   * @param {string} path the API path, e.g. /data/wow/guild/crusade/roster
   * @param {string|null} [since] the Last-Modified of the copy already held; unchanged data answers 304
   * @param {string} [namespace]
   * @returns {Promise<{status: number, modified: string|null, body: object|null}>}
   */
  async get(path, since = null, namespace = this.namespace) {
    const url = `https://${this.region}.api.blizzard.com${path}?namespace=${namespace}&locale=en_US`;
    for (let attempt = 1; ; attempt++) {
      const headers = { Authorization: `Bearer ${await this.token()}` };
      if (since) headers["If-Modified-Since"] = since;
      const res = await this.fetch(url, { headers });
      if (res.status === 401 && attempt === 1) {
        this.cachedToken = null;
        continue;
      }
      if ((res.status === 429 || res.status >= 500) && attempt < BattleNetClient.RETRIES) {
        await this.wait(1000 * attempt * attempt);
        continue;
      }
      const body = res.status === 200 ? await res.json() : null;
      return { status: res.status, modified: res.headers.get("last-modified"), body };
    }
  }

  /**
   * @param {string} guildSlug e.g. "crusade"
   * @param {string|null} [since]
   */
  roster(guildSlug, since = null) {
    return this.get(`/data/wow/guild/${encodeURIComponent(guildSlug)}/roster`, since);
  }

  /**
   * @param {string} characterSlug e.g. "ragestrike-microwarrior"
   * @param {string|null} [since]
   */
  professions(characterSlug, since = null) {
    return this.get(`/profile/wow/character/${encodeURIComponent(characterSlug)}/professions`, since);
  }

  /**
   * @param {number} recipeId an Armory recipe id (not a spell id)
   */
  recipe(recipeId) {
    return this.get(`/data/wow/recipe/${Number(recipeId)}`, null, this.staticNamespace);
  }
}

module.exports = { BattleNetClient, BattleNetError };
