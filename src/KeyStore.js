const fs = require("fs");
const JsonStore = require("./JsonStore");

/**
 * The API keys each person enters for themselves. Secrets are encrypted with Windows' own per-user protection
 * (Electron's safeStorage), so the file is useless on another account or PC. The client ID is shown back in Settings;
 * the secret never leaves this store except to sign in.
 */
class KeyStore {
  /**
   * @param {object} options
   * @param {string} options.file where the encrypted keys are kept
   * @param {{available: () => Promise<boolean>, encrypt: (text: string) => Promise<Buffer>,
   *   decrypt: (data: Buffer) => Promise<{result: string, shouldReEncrypt: boolean}>}} options.cipher
   */
  constructor({ file, cipher }) {
    this.store = new JsonStore(file, () => ({}));
    this.cipher = cipher;
    this.keys = this.store.load();
  }

  /**
   * @param {string} service e.g. "battlenet"
   * @returns {boolean}
   */
  has(service) {
    return Boolean(this.keys[service] && this.keys[service].clientId && this.keys[service].secret);
  }

  /**
   * @param {string} service
   * @returns {Promise<{clientId: string, clientSecret: string}|null>}
   */
  async get(service) {
    if (!this.has(service)) return null;
    const held = this.keys[service];
    if (!held.encrypted) return { clientId: held.clientId, clientSecret: held.secret };
    const { result, shouldReEncrypt } = await this.cipher.decrypt(Buffer.from(held.secret, "base64"));
    if (shouldReEncrypt) await this.set(service, { clientId: held.clientId, clientSecret: result });
    return { clientId: held.clientId, clientSecret: result };
  }

  /**
   * @param {string} service
   * @returns {string|null} the client ID, for showing in Settings
   */
  clientIdOf(service) {
    return this.has(service) ? this.keys[service].clientId : null;
  }

  /**
   * @param {string} service
   * @param {{clientId: string, clientSecret: string}} keys
   */
  async set(service, { clientId, clientSecret }) {
    const encrypted = await this.cipher.available();
    const secret = encrypted ? (await this.cipher.encrypt(clientSecret)).toString("base64") : clientSecret;
    this.keys[service] = { clientId: clientId.trim(), secret, encrypted };
    this.store.save(this.keys);
  }

  /**
   * Takes keys from a file the person already keeps them in ({"clientId", "clientSecret"}), when none are saved yet.
   *
   * @param {string} service
   * @param {string} file
   * @returns {Promise<boolean>} whether keys were taken
   */
  async prefill(service, file) {
    if (this.has(service) || !fs.existsSync(file)) return false;
    let keys;
    try {
      keys = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return false;
    }
    if (!keys.clientId || !keys.clientSecret) return false;
    await this.set(service, { clientId: keys.clientId, clientSecret: keys.clientSecret });
    return true;
  }
}

module.exports = KeyStore;
