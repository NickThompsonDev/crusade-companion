/**
 * Raised when Warcraft Logs refuses the keys or a query can't be completed.
 */
class WarcraftLogsError extends Error {
  /**
   * @param {string} message what went wrong, worded for the person running the app
   * @param {number} [status] the HTTP status, when there was one
   */
  constructor(message, status) {
    super(message);
    this.name = "WarcraftLogsError";
    this.status = status;
  }

  /**
   * @returns {boolean} whether the hourly budget for searches ("database points") is used up. Reading a report by
   *   its code still works then.
   */
  get outOfSearchPoints() {
    return /database points/i.test(this.message);
  }
}

/**
 * Warcraft Logs' GraphQL API for WoW Forever. It signs in on the Forever site with the person's own client keys, but
 * the data comes from the main site's API: Forever's own /api/v2/client answers 404.
 */
class WarcraftLogsClient {
  static TOKEN_URL = "https://forever.warcraftlogs.com/oauth/token";
  static API_URL = "https://www.warcraftlogs.com/api/v2/client";
  static RETRIES = 3;

  /**
   * @param {object} options
   * @param {string} options.clientId
   * @param {string} options.clientSecret
   * @param {typeof fetch} [options.fetchImpl]
   * @param {(ms: number) => Promise<void>} [options.wait]
   */
  constructor({ clientId, clientSecret, fetchImpl = fetch, wait = WarcraftLogsClient.sleep }) {
    this.clientId = clientId;
    this.clientSecret = clientSecret;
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
   * @returns {Promise<string>} an access token, reused until shortly before it expires
   */
  async token() {
    if (this.cachedToken && this.cachedToken.expires > Date.now() + 60000) return this.cachedToken.value;
    const credentials = Buffer.from(`${this.clientId}:${this.clientSecret}`).toString("base64");
    const res = await this.fetch(WarcraftLogsClient.TOKEN_URL, {
      method: "POST",
      headers: { Authorization: `Basic ${credentials}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: "grant_type=client_credentials",
    });
    if (res.status === 401 || res.status === 400) {
      throw new WarcraftLogsError("Warcraft Logs didn't accept these API keys. Check the client ID and secret.",
        res.status);
    }
    if (!res.ok) throw new WarcraftLogsError(`Warcraft Logs sign-in failed (${res.status}).`, res.status);
    const body = await res.json();
    const lifetime = Number(body.expires_in) || 3600;
    this.cachedToken = { value: body.access_token, expires: Date.now() + lifetime * 1000 };
    return this.cachedToken.value;
  }

  /**
   * @param {string} text the GraphQL query
   * @param {object} [variables]
   * @returns {Promise<object>} the query's data
   */
  async query(text, variables = {}) {
    for (let attempt = 1; ; attempt++) {
      const res = await this.fetch(WarcraftLogsClient.API_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${await this.token()}`, "Content-Type": "application/json" },
        body: JSON.stringify({ query: text, variables }),
      });
      if (res.status === 401 && attempt === 1) {
        this.cachedToken = null;
        continue;
      }
      if (res.status >= 500 && attempt < WarcraftLogsClient.RETRIES) {
        await this.wait(1000 * attempt * attempt);
        continue;
      }
      if (!res.ok) {
        throw new WarcraftLogsError(`Warcraft Logs answered ${res.status}: ${(await res.text()).slice(0, 200)}`,
          res.status);
      }
      const json = await res.json();
      if (json.errors) throw new WarcraftLogsError(json.errors.map(e => e.message).join("; ").slice(0, 600));
      return json.data;
    }
  }

  /**
   * @returns {Promise<{limitPerHour: number, pointsSpentThisHour: number}>}
   */
  async points() {
    return (await this.query("{ rateLimitData { limitPerHour pointsSpentThisHour } }")).rateLimitData;
  }
}

module.exports = { WarcraftLogsClient, WarcraftLogsError };
