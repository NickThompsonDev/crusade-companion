const os = require("os");
const path = require("path");
const fs = require("fs");
const { app, BrowserWindow, Tray, Menu, ipcMain, dialog, shell, safeStorage, nativeImage, screen } = require("electron");
const { autoUpdater } = require("electron-updater");
const Companion = require("./src/Companion");
const AppUpdates = require("./src/AppUpdates");
const PictureDecoder = require("./src/blueposts/PictureDecoder");
const ReportLink = require("./src/warcraftlogs/ReportLink");

/**
 * Crusade Companion's desktop shell: one window, a tray icon that keeps it running when the window is closed, and the
 * bridge between the window and the Companion. The installed app updates itself from its GitHub releases. Start with --hidden to open in the tray only, with --play to start
 * WoW Forever as well (in the tray; the WoW Forever desktop shortcut does this), or with --capture <file.png> to save
 * a picture of the window and quit (with --view <name>, --post <blue post id>, --popup, --scroll <px>, --wait <ms>).
 */
class CompanionApp {
  static LINKS = Object.freeze({
    battlenetKeys: "https://develop.battle.net/access/clients",
    warcraftlogsKeys: "https://forever.warcraftlogs.com/api/clients",
  });

  static WINDOW_SIZE = Object.freeze({ width: 1000, height: 974 });

  constructor() {
    this.window = null;
    this.tray = null;
    this.quitting = false;
    this.companion = null;
    this.updates = null;
    this.capturePath = CompanionApp.argument("--capture");
    this.play = process.argv.includes("--play");
    this.balloonClick = null;
  }

  /**
   * @param {string} flag
   * @returns {string|null} the value after the flag
   */
  static argument(flag) {
    const at = process.argv.indexOf(flag);
    return at >= 0 && process.argv[at + 1] ? process.argv[at + 1] : null;
  }

  start() {
    if (!this.capturePath && !app.requestSingleInstanceLock()) {
      app.quit();
      return;
    }
    app.setAppUserModelId("gg.crusade.companion");
    app.on("second-instance", (_, argv) => (argv.includes("--play") ? this.companion.play() : this.show()));
    app.on("before-quit", () => {
      this.quitting = true;
    });
    app.on("window-all-closed", () => {
      if (!this.companion.settings.get("keepInTray")) app.quit();
    });
    app.whenReady().then(() => this.ready());
  }

  ready() {
    this.companion = new Companion({
      dataDir: app.getPath("userData"),
      cipher: CompanionApp.cipher(),
      prefillDir: path.join(os.homedir(), ".crusade"),
      pictureDecoder: new PictureDecoder(nativeImage),
      version: app.getVersion(),
    });
    this.updates = new AppUpdates({ updater: autoUpdater, installed: app.isPackaged, version: app.getVersion(),
      log: this.companion.log });
    this.registerIpc();
    this.createWindow();
    this.createTray();
    this.companion.on("changed", () => this.pushSnapshot());
    this.companion.on("kill-found", found => this.tellKillFound(found));
    this.companion.on("blue-posts", posts => this.tellBluePosts(posts));
    this.updates.on("changed", () => this.pushSnapshot());
    if (this.capturePath) return;
    this.updates.start();
    this.companion.start().then(() => this.play && this.companion.play());
  }

  /**
   * @param {{boss: string, code: string, title: string, sent: boolean}} found
   */
  tellKillFound(found) {
    if (!this.companion.settings.get("notifyKills")) return;
    this.balloon(`${found.boss} is in the logs`, found.sent
      ? "Type /reload in game once loot is done, to add the kill to your team's raid log."
      : `Found in "${found.title}". Nothing new for the addon.`, () => this.show());
  }

  /**
   * New blue posts: a popup in the window when it's open. In game, the addon announces them itself at the next login
   * or /reload (the Companion writes them into its Data folder), so there's no Windows notification.
   *
   * @param {object[]} posts newest first
   */
  tellBluePosts(posts) {
    const visible = this.window && !this.window.isDestroyed() && this.window.isVisible();
    if (visible && posts.length) this.window.webContents.send("companion:new-blue-post", posts[0], posts.length);
  }

  /**
   * @param {number} id
   */
  openBluePost(id) {
    this.show();
    this.window.webContents.send("companion:open-blue-post", id);
  }

  /**
   * @param {string} title
   * @param {string} content
   * @param {() => void} onClick
   */
  balloon(title, content, onClick) {
    if (!this.tray) return;
    this.balloonClick = onClick;
    this.tray.displayBalloon({ title, content, icon: CompanionApp.image("icon.png") });
  }

  /**
   * @returns {object} Windows' per-user encryption, for the KeyStore
   */
  static cipher() {
    return {
      available: () => safeStorage.isAsyncEncryptionAvailable(),
      encrypt: text => safeStorage.encryptStringAsync(text),
      decrypt: data => safeStorage.decryptStringAsync(data),
    };
  }

  /**
   * @param {string} name
   * @returns {Electron.NativeImage}
   */
  static image(name) {
    return nativeImage.createFromPath(path.join(__dirname, "assets", name));
  }

  /**
   * @returns {{width: number, height: number}} the default window size, made smaller on screens it doesn't fit
   */
  static windowSize() {
    const area = screen.getPrimaryDisplay().workAreaSize;
    return {
      width: Math.min(CompanionApp.WINDOW_SIZE.width, area.width),
      height: Math.min(CompanionApp.WINDOW_SIZE.height, area.height),
    };
  }

  createWindow() {
    const hidden = process.argv.includes("--hidden") || this.play;
    this.window = new BrowserWindow({
      ...CompanionApp.windowSize(),
      minWidth: 820,
      minHeight: 560,
      show: !hidden && !this.capturePath,
      backgroundColor: "#14161b",
      title: "Crusade Companion",
      icon: CompanionApp.image("icon.png"),
      autoHideMenuBar: true,
      webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true },
    });
    this.window.removeMenu();
    this.window.loadFile(path.join(__dirname, "ui", "index.html"));
    this.window.on("close", event => {
      if (this.quitting || !this.companion.settings.get("keepInTray")) return;
      event.preventDefault();
      this.window.hide();
    });
    this.window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    this.window.webContents.on("will-navigate", event => event.preventDefault());
    if (this.capturePath) this.window.webContents.once("did-finish-load", () => this.capture());
  }

  async capture() {
    const view = CompanionApp.argument("--view");
    if (view) await this.window.webContents.executeJavaScript(`window.showView && window.showView(${JSON.stringify(view)})`);
    const post = Number(CompanionApp.argument("--post"));
    if (post) {
      this.window.webContents.send("companion:open-blue-post", post);
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    const scroll = Number(CompanionApp.argument("--scroll")) || 0;
    if (scroll) await this.window.webContents.executeJavaScript(`document.querySelector("main").scrollTop = ${scroll}`);
    if (process.argv.includes("--popup")) {
      await this.window.webContents.executeJavaScript("window.showBluePopup && window.showBluePopup()");
    }
    await new Promise(resolve => setTimeout(resolve, Number(CompanionApp.argument("--wait")) || 1500));
    const picture = await this.window.webContents.capturePage();
    fs.writeFileSync(this.capturePath, picture.toPNG());
    this.quitting = true;
    app.quit();
  }

  createTray() {
    this.tray = new Tray(CompanionApp.image("tray.png"));
    this.tray.setToolTip("Crusade Companion");
    this.tray.on("click", () => this.show());
    this.tray.on("balloon-click", () => {
      const action = this.balloonClick || (() => this.show());
      this.balloonClick = null;
      action();
    });
    this.updateTrayMenu();
  }

  updateTrayMenu() {
    const running = this.companion.running;
    const searching = this.companion.warcraftLogs.has("full");
    const latest = this.companion.bluePosts.snapshot().latestId;
    const update = this.updates.snapshot();
    const restart = update.state === "ready"
      ? [{ label: `Restart to update to ${update.next}`, click: () => this.installUpdate() }, { type: "separator" }]
      : [];
    this.tray.setContextMenu(Menu.buildFromTemplate([
      ...restart,
      { label: "Open Crusade Companion", click: () => this.show() },
      { label: "Play WoW Forever", click: () => this.companion.play() },
      { label: "Latest Blue Post!", enabled: latest !== null, click: () => this.openBluePost(latest) },
      { type: "separator" },
      { label: running ? "Syncing the Armory..." : "Sync the Armory now", enabled: !running,
        click: () => this.companion.syncArmory("manual") },
      { label: searching ? "Searching Warcraft Logs..." : "Sync Warcraft Logs now", enabled: !searching,
        click: () => this.companion.syncLogs() },
      { type: "separator" },
      { label: "Quit", click: () => {
        this.quitting = true;
        app.quit();
      } },
    ]));
  }

  show() {
    if (!this.window) return;
    if (this.window.isMinimized()) this.window.restore();
    this.window.show();
    this.window.focus();
  }

  /**
   * @returns {object} the Companion's state plus the app's own update status
   */
  snapshot() {
    return { ...this.companion.snapshot(), updates: this.updates.snapshot() };
  }

  installUpdate() {
    this.quitting = this.updates.install();
  }

  pushSnapshot() {
    if (this.window && !this.window.isDestroyed()) {
      this.window.webContents.send("companion:changed", this.snapshot());
    }
    if (this.tray) this.updateTrayMenu();
  }

  registerIpc() {
    ipcMain.handle("companion:snapshot", () => this.snapshot());
    ipcMain.handle("companion:check-updates", () => this.updates.check());
    ipcMain.handle("companion:install-update", () => this.installUpdate());
    ipcMain.handle("companion:sync-armory", () => {
      this.companion.syncArmory("manual");
      return true;
    });
    ipcMain.handle("companion:sync-logs", () => {
      this.companion.syncLogs();
      return true;
    });
    ipcMain.handle("companion:add-report", (_, text) => this.companion.addReport(String(text || "")));
    ipcMain.handle("companion:open-report", (_, code) => {
      const url = ReportLink.url(code);
      if (url) shell.openExternal(url);
    });
    ipcMain.handle("companion:play", () => this.companion.play());
    ipcMain.handle("companion:blue-post", (_, id) => this.companion.bluePosts.post(Number(id)));
    ipcMain.handle("companion:blue-read", (_, id) => this.companion.bluePosts.markRead(Number(id)));
    ipcMain.handle("companion:open-url", (_, url) => CompanionApp.openWebPage(url));
    ipcMain.handle("companion:settings", (_, patch) => this.updateSettings(patch));
    ipcMain.handle("companion:keys", (_, service, keys) => this.companion.saveKeys(service, keys));
    ipcMain.handle("companion:browse", () => this.browseFolder());
    ipcMain.handle("companion:open", (_, id) => this.openLink(id));
  }

  /**
   * @param {object} patch
   * @returns {{ok: boolean, error?: string}}
   */
  updateSettings(patch) {
    const result = this.companion.updateSettings(patch);
    if (result.ok && "startWithWindows" in patch) {
      const args = app.isPackaged ? ["--hidden"] : [app.getAppPath(), "--hidden"];
      app.setLoginItemSettings({ openAtLogin: Boolean(patch.startWithWindows), args });
    }
    return result;
  }

  /**
   * @returns {Promise<{ok: boolean, error?: string}|null>} null when the person cancels
   */
  async browseFolder() {
    const picked = await dialog.showOpenDialog(this.window, {
      title: "Choose your World of Warcraft folder",
      properties: ["openDirectory"],
      defaultPath: this.companion.settings.get("wowFolder") || undefined,
    });
    if (picked.canceled || !picked.filePaths.length) return null;
    return this.companion.updateSettings({ wowFolder: picked.filePaths[0] });
  }

  /**
   * Opens a link from a blue post in the person's browser. Only web pages (https) are opened.
   *
   * @param {string} url
   */
  static openWebPage(url) {
    try {
      const page = new URL(String(url));
      if (page.protocol === "https:") shell.openExternal(page.href);
    } catch {
      return;
    }
  }

  /**
   * @param {string} id one of CompanionApp.LINKS
   */
  openLink(id) {
    const url = CompanionApp.LINKS[id];
    if (url) shell.openExternal(url);
  }
}

new CompanionApp().start();
