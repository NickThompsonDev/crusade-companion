const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

/**
 * Builds the Windows installer and publishes it as a GitHub release through the GitHub CLI. The CLI makes the release
 * public only after the installer, its blockmap and latest.yml (the feed installed copies read) have all uploaded, so
 * installed copies never see a half-made release. Raise the version in package.json, commit and push, then run
 * npm run release.
 */
class Release {
  /**
   * @param {string} root the app's folder
   */
  constructor(root) {
    this.root = root;
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const target = pkg.build.publish[0];
    this.version = pkg.version;
    this.tag = `v${pkg.version}`;
    this.repo = `${target.owner}/${target.repo}`;
    this.dist = path.join(root, pkg.build.directories.output);
  }

  /**
   * @param {string} command
   * @param {string[]} args
   * @param {object} [options]
   * @returns {string} what the command printed
   */
  run(command, args, options = {}) {
    return execFileSync(command, args, { cwd: this.root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"],
      ...options }) || "";
  }

  publish() {
    this.checkReady();
    this.build();
    const files = this.assets();
    console.log(`Publishing ${this.tag} to ${this.repo}...`);
    this.run("gh", ["release", "create", this.tag, ...files, "--repo", this.repo, "--target", this.commit(),
      "--title", this.version, "--notes", this.notes()], { stdio: "inherit" });
    console.log(`Released ${this.version}: https://github.com/${this.repo}/releases/tag/${this.tag}`);
  }

  checkReady() {
    if (this.run("git", ["status", "--porcelain"]).trim()) throw new Error("Commit your changes first.");
    this.run("git", ["fetch", "--quiet"]);
    if (this.commit() !== this.run("git", ["rev-parse", "@{u}"]).trim()) throw new Error("Push your commits first.");
    if (this.released()) throw new Error(`${this.tag} is already released. Raise the version in package.json.`);
  }

  /**
   * @returns {boolean}
   */
  released() {
    try {
      this.run("gh", ["release", "view", this.tag, "--repo", this.repo], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  }

  build() {
    fs.rmSync(this.dist, { recursive: true, force: true });
    this.run(process.execPath, [require.resolve("electron-builder/cli.js"), "--win", "--publish", "never"],
      { stdio: "inherit" });
  }

  /**
   * @returns {string[]} the installer, its blockmap and latest.yml, checked against the version being released
   */
  assets() {
    const feedFile = path.join(this.dist, "latest.yml");
    const feed = fs.readFileSync(feedFile, "utf8");
    const version = (/^version: (.+)$/m.exec(feed) || [])[1];
    if (version !== this.version) throw new Error(`latest.yml is for ${version}, not ${this.version}.`);
    const installer = path.join(this.dist, /^path: (.+)$/m.exec(feed)[1]);
    const files = [installer, `${installer}.blockmap`, feedFile];
    const missing = files.filter(file => !fs.existsSync(file));
    if (missing.length) throw new Error(`The build didn't make ${missing.map(file => path.basename(file)).join(", ")}.`);
    return files;
  }

  /**
   * @returns {string}
   */
  commit() {
    return this.run("git", ["rev-parse", "HEAD"]).trim();
  }

  /**
   * @returns {string} the last commit's message body, without its trailers
   */
  notes() {
    const body = this.run("git", ["log", "-1", "--format=%b"]).split("\n")
      .filter(line => !/^Co-Authored-By:/i.test(line)).join("\n").trim();
    return body || `Crusade Companion ${this.version}`;
  }
}

try {
  new Release(path.join(__dirname, "..")).publish();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
