class Format {
  static clock(ms) {
    return new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }

  static when(ms) {
    const date = new Date(ms);
    const today = new Date();
    const yesterday = new Date(Date.now() - 86400000);
    if (date.toDateString() === today.toDateString()) return `today at ${Format.clock(ms)}`;
    if (date.toDateString() === yesterday.toDateString()) return `yesterday at ${Format.clock(ms)}`;
    return `${date.toLocaleDateString([], { month: "short", day: "numeric" })} at ${Format.clock(ms)}`;
  }

  static day(ms) {
    return new Date(ms).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
  }

  static until(ms) {
    const minutes = Math.round((ms - Date.now()) / 60000);
    if (minutes <= 0) return "Now";
    if (minutes < 60) return `In ${minutes} min`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest ? `In ${hours} h ${rest} min` : `In ${hours} h`;
  }

  static number(n) {
    return Number(n).toLocaleString();
  }
}

class Dom {
  static byId(id) {
    return document.getElementById(id);
  }

  static make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  static fill(id, nodes) {
    Dom.byId(id).replaceChildren(...nodes);
  }

  static status(node, kind, text) {
    node.className = `field-status ${kind || ""}`;
    node.textContent = text;
  }
}

class Navigation {
  constructor() {
    this.items = [...document.querySelectorAll(".nav-item")];
    this.items.forEach(item => item.addEventListener("click", () => this.show(item.dataset.view)));
  }

  show(view) {
    this.current = view;
    this.items.forEach(item => item.classList.toggle("active", item.dataset.view === view));
    Dom.byId("latest-blue").classList.toggle("active", view === "blue");
    document.querySelectorAll(".view").forEach(section => {
      section.classList.toggle("hidden", section.id !== `view-${view}`);
    });
    document.querySelector("main").scrollTop = 0;
  }
}

class PostRenderer {
  static KEEP = new Set(["p", "br", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "strong", "b", "em", "i", "u",
    "s", "del", "ins", "blockquote", "code", "pre", "hr", "table", "thead", "tbody", "tr", "th", "td", "details",
    "summary", "sup", "sub", "small"]);
  static DROP = new Set(["script", "style", "iframe", "object", "embed", "noscript", "svg", "video", "audio", "form",
    "input", "button", "textarea", "select", "link", "meta", "template", "head", "title"]);
  static FORUM = "https://us.forums.blizzard.com";

  constructor(api) {
    this.api = api;
  }

  /**
   * Rebuilds a forum post from its HTML with only plain formatting elements, so nothing in it can run or restyle the
   * app. Links open in the browser.
   */
  render(html) {
    const parsed = new DOMParser().parseFromString(html, "text/html");
    const body = Dom.make("div", "post-body");
    this.copyChildren(parsed.body, body);
    return body;
  }

  copyChildren(from, to) {
    for (const child of from.childNodes) {
      const copy = this.copy(child);
      if (copy) to.append(copy);
    }
  }

  copy(node) {
    if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.textContent);
    if (node.nodeType !== Node.ELEMENT_NODE) return null;
    const tag = node.tagName.toLowerCase();
    if (PostRenderer.DROP.has(tag) || node.classList.contains("meta")) return null;
    if (tag === "a") return this.link(node);
    if (tag === "img") return this.image(node);
    const name = tag === "aside" ? "blockquote" : tag;
    const target = PostRenderer.KEEP.has(name) ? document.createElement(name) : document.createDocumentFragment();
    this.copyChildren(node, target);
    return target;
  }

  link(node) {
    const href = node.getAttribute("href") || "";
    const url = href.startsWith("#") ? null : PostRenderer.webPage(href);
    const holder = url ? Dom.make("a", "post-link") : document.createDocumentFragment();
    this.copyChildren(node, holder);
    if (!url) return holder;
    if (!holder.textContent.trim() && !holder.querySelector("img")) return null;
    holder.title = url;
    holder.tabIndex = 0;
    holder.setAttribute("role", "link");
    holder.addEventListener("click", event => {
      event.preventDefault();
      this.api.openUrl(url);
    });
    return holder;
  }

  image(node) {
    const src = PostRenderer.webPage(node.getAttribute("src") || "");
    if (!src) return null;
    const emoji = node.classList.contains("emoji");
    const img = Dom.make("img", emoji ? "emoji" : "post-image");
    img.src = src;
    img.alt = node.getAttribute("alt") || "";
    img.loading = "lazy";
    return img;
  }

  static webPage(value) {
    try {
      const url = new URL(value, PostRenderer.FORUM);
      return url.protocol === "https:" ? url.href : null;
    } catch {
      return null;
    }
  }
}

class BluePostsView {
  constructor(api, navigation) {
    this.api = api;
    this.navigation = navigation;
    this.renderer = new PostRenderer(api);
    this.posts = [];
    this.selected = null;
    this.shown = null;
    Dom.byId("latest-blue").addEventListener("click", () => this.openLatest());
  }

  openLatest() {
    if (this.posts.length) this.open(this.posts[0].id);
    else this.navigation.show("blue");
  }

  async open(id) {
    this.navigation.show("blue");
    this.selected = id;
    await this.show(id);
    this.api.markBlueRead(id);
  }

  async show(id) {
    if (this.loading === id) return;
    this.loading = id;
    const post = await this.api.bluePost(id);
    if (this.loading !== id) return;
    this.loading = null;
    this.shown = id;
    this.renderReader(post);
    this.renderList();
  }

  render(s) {
    const b = s.bluePosts;
    this.posts = b.posts;
    const badge = Dom.byId("blue-badge");
    badge.textContent = b.unread > 9 ? "9+" : String(b.unread);
    badge.classList.toggle("hidden", b.unread === 0);
    Dom.byId("blue-note").textContent = this.note(b);
    Dom.byId("blue-delivery").textContent = BluePostsView.delivery(b.delivery);
    this.renderList();
    const wanted = this.selected || b.latestId;
    if (wanted && wanted !== this.shown) this.show(wanted);
    if (!wanted) this.renderEmpty(b);
  }

  note(b) {
    if (!b.lastCheck) return "Checking the forums...";
    const checked = `Checked ${Format.when(b.lastCheck.at)}.`;
    if (!b.lastCheck.ok) return `The last check failed (${b.lastCheck.error}). ${checked}`;
    return `${b.posts.length} recent posts by Blizzard in the WoW Forever forums. ${checked}`;
  }

  static delivery(d) {
    if (!d) return "";
    if (d.reason === "written" || d.reason === "unchanged") {
      return `In the addon since ${Format.when(d.at * 1000)}. It shows new ones at your next login or /reload.`;
    }
    if (d.reason === "missing") return "Your addon version can't take blue posts yet. They'll be sent once it's updated.";
    if (d.reason === "off") return "Not sent to the addon (turned off in Settings).";
    return `Couldn't send them to the addon: ${d.error}`;
  }

  renderList() {
    Dom.fill("blue-rows", this.posts.map(post => {
      const row = Dom.make("button", `blue-row${post.id === this.shown ? " selected" : ""}`);
      const title = Dom.make("div", "blue-row-title", post.title);
      if (post.unread) title.prepend(Dom.make("span", "new-tag", "New"));
      const place = post.postNumber > 1 ? ` · reply #${post.postNumber}` : "";
      row.append(title, Dom.make("div", "blue-row-meta", `${post.author} · ${Format.when(post.createdAt)}${place}`));
      row.addEventListener("click", () => this.open(post.id));
      const item = Dom.make("li");
      item.append(row);
      return item;
    }));
  }

  renderReader(post) {
    const reader = Dom.byId("blue-reader");
    if (!post) {
      reader.replaceChildren(Dom.make("p", "muted", "This post isn't kept anymore."));
      return;
    }
    const forum = Dom.make("button", "", "Read the whole thread on the forums");
    forum.addEventListener("click", () => this.api.openUrl(post.url));
    const head = Dom.make("header", "blue-head");
    head.append(Dom.make("h2", "blue-title", post.title), BluePostsView.meta(post));
    const foot = Dom.make("footer", "blue-foot");
    foot.append(forum);
    const parts = [head, this.renderer.render(post.cooked), foot];
    if (post.context) parts.splice(1, 0, this.renderContext(post.context));
    reader.replaceChildren(...parts);
    reader.scrollTop = 0;
  }

  renderContext(context) {
    const box = Dom.make("details", "blue-context");
    const label = context.replyTo
      ? `In reply to ${context.author} (post #${context.postNumber})`
      : `The thread's first post, by ${context.author}`;
    box.append(Dom.make("summary", "", label), this.renderer.render(context.cooked));
    return box;
  }

  renderEmpty(b) {
    Dom.byId("blue-reader").replaceChildren(Dom.make("p", "muted", b.lastCheck && !b.lastCheck.ok
      ? "Couldn't reach the Blizzard forums yet. The app tries again every 15 minutes."
      : "No WoW Forever blue posts yet. The app checks the forums every 15 minutes."));
  }

  static meta(post) {
    const meta = Dom.make("div", "blue-meta");
    meta.append(Dom.make("span", "blue-name", post.author));
    if (post.authorTitle) meta.append(Dom.make("span", "blue-role", post.authorTitle));
    meta.append(Dom.make("span", "", Format.when(post.createdAt)));
    if (post.postNumber > 1) meta.append(Dom.make("span", "", `Reply #${post.postNumber} in the thread`));
    return meta;
  }
}

class NewPostPopup {
  constructor(onView) {
    this.box = Dom.byId("blue-popup");
    this.post = null;
    Dom.byId("blue-popup-later").addEventListener("click", () => this.hide());
    Dom.byId("blue-popup-view").addEventListener("click", () => {
      const post = this.post;
      this.hide();
      if (post) onView(post);
    });
    document.addEventListener("keydown", event => {
      if (event.key === "Escape") this.hide();
    });
  }

  show(post, count = 1) {
    this.post = post;
    Dom.byId("blue-popup-title").textContent = post.title;
    Dom.byId("blue-popup-meta").replaceChildren(...BluePostsView.meta(post).childNodes);
    const more = count > 1 ? ` (${count - 1} more new)` : "";
    Dom.byId("blue-popup-excerpt").textContent = `${post.excerpt}${more}`;
    this.box.classList.remove("hidden");
    Dom.byId("blue-popup-view").focus();
  }

  hide() {
    this.box.classList.add("hidden");
    this.post = null;
  }
}

class ArmoryCard {
  static REASONS = { missing: "Not in the list yet", ambiguous: "The list has two recipes with this name" };

  constructor(api) {
    this.api = api;
    Dom.byId("sync-armory").addEventListener("click", () => this.api.syncArmory());
  }

  render(s) {
    this.renderStatus(s);
    this.renderStats(s);
    this.renderDelivery(s);
    this.renderUnmatched(s);
  }

  renderStatus(s) {
    const a = s.armory;
    const line = Dom.byId("armory-status");
    const bar = Dom.byId("armory-progress");
    Dom.byId("sync-armory").disabled = a.running || Boolean(a.blocker);
    Dom.byId("sync-armory").textContent = a.running ? "Syncing..." : "Sync now";
    bar.classList.toggle("hidden", !a.running);
    if (a.running) {
      const p = a.progress || { done: 0, total: 0 };
      line.replaceChildren(p.total
        ? `Reading professions: ${Format.number(p.done)} of ${Format.number(p.total)} characters`
        : "Reading the guild roster");
      bar.firstElementChild.style.width = p.total ? `${(100 * p.done) / p.total}%` : "0%";
      return;
    }
    if (a.lastRun && !a.lastRun.ok) {
      line.replaceChildren(Dom.make("span", "bad", `Last sync failed ${Format.when(a.lastRun.at)}: ${a.lastRun.error}`));
      return;
    }
    if (a.lastGood) {
      line.replaceChildren(Dom.make("span", "ok", "Up to date. "),
        `Last synced ${Format.when(a.lastGood.at)}, in ${a.lastGood.seconds} seconds.`);
      return;
    }
    line.replaceChildren(Dom.make("span", "warn", a.blocker ? "Not set up yet." : "Not synced yet."));
  }

  renderStats(s) {
    const g = s.armory.lastGood;
    Dom.byId("stat-members").textContent = g ? Format.number(g.counts.members) : "-";
    Dom.byId("stat-crafters").textContent = g ? Format.number(g.characters) : "-";
    Dom.byId("stat-updated").textContent = g ? Format.number(g.counts.changed) : "-";
    Dom.byId("stat-next").textContent = s.armory.nextAt === null ? "Off" : Format.until(s.armory.nextAt);
  }

  renderDelivery(s) {
    const box = Dom.byId("addon-delivery");
    const f = s.folder;
    const file = s.armory.lastGood && s.armory.lastGood.file;
    if (!f.addonFound) {
      box.replaceChildren("The Crusade addon wasn't found. Choose your WoW Forever folder in Settings.");
      return;
    }
    if (!f.armoryReady) {
      box.replaceChildren(Dom.make("b", "", `Addon ${f.addonVersion || ""} `),
        "can't take Armory data yet. The app keeps syncing and sends it once the addon is updated.");
      return;
    }
    if (file && file.at) {
      const sent = Format.when(file.at * 1000);
      box.replaceChildren(Dom.make("b", "", "Sent to the addon "),
        file.reason === "written" ? `${sent}. Type /reload in game to load it.` : `${sent}. Nothing new since then.`);
      return;
    }
    box.replaceChildren(Dom.make("b", "", `Addon ${f.addonVersion || ""} `), "is ready for Armory data.");
  }

  renderUnmatched(s) {
    const list = (s.armory.lastGood && s.armory.lastGood.unmatched) || [];
    Dom.byId("unmatched-card").classList.toggle("hidden", list.length === 0);
    Dom.fill("unmatched-rows", list.map(u => {
      const row = Dom.make("tr");
      row.append(Dom.make("td", "", u.profession), Dom.make("td", "", u.name),
        Dom.make("td", "", ArmoryCard.REASONS[u.reason] || u.reason), Dom.make("td", "num", Format.number(u.characters)));
      return row;
    }));
  }
}

class LogsCard {
  constructor(api) {
    this.api = api;
    Dom.byId("sync-logs").addEventListener("click", () => this.api.syncLogs());
  }

  render(s) {
    this.renderStatus(s.warcraftLogs);
    this.renderStats(s.warcraftLogs);
    this.renderGame(s.warcraftLogs.game);
    this.renderDelivery(s);
  }

  renderStatus(w) {
    const line = Dom.byId("logs-status");
    const searching = w.running === "full search" || w.waiting.includes("full search");
    Dom.byId("sync-logs").disabled = searching || Boolean(w.blocker);
    Dom.byId("sync-logs").textContent = searching ? "Searching..." : "Sync now";
    if (w.running) {
      line.replaceChildren(`Syncing (${w.running})...`);
      return;
    }
    if (w.lastRun && !w.lastRun.ok) {
      line.replaceChildren(Dom.make("span", "bad", `Last sync failed ${Format.when(w.lastRun.at)}: ${w.lastRun.error}`));
      return;
    }
    if (w.lastGood) {
      const skipped = w.lastGood.skipped.length
        ? Dom.make("span", "warn", " Some searches waited: the hourly search budget was used up.") : "";
      line.replaceChildren(Dom.make("span", "ok", "Up to date. "),
        `Last synced ${Format.when(w.lastGood.at)} (${w.lastGood.why}), in ${w.lastGood.seconds} seconds.`, skipped);
      return;
    }
    line.replaceChildren(Dom.make("span", "warn", w.blocker ? "Not set up yet." : "Not synced yet."));
  }

  renderStats(w) {
    const synced = Boolean(w.lastGood) || w.reports.length > 0;
    const sum = key => w.reports.reduce((total, r) => total + r[key], 0);
    Dom.byId("stat-reports").textContent = synced ? Format.number(w.reports.length) : "-";
    Dom.byId("stat-kills").textContent = synced ? Format.number(sum("kills")) : "-";
    Dom.byId("stat-loot").textContent = synced ? Format.number(sum("loot")) : "-";
    const points = w.lastGood && w.lastGood.points;
    const fresh = points && Date.now() - w.lastGood.at < 3600000;
    Dom.byId("stat-points").textContent = fresh
      ? `${Format.number(Math.round(points.pointsSpentThisHour))} of ${Format.number(points.limitPerHour)}` : "-";
  }

  renderGame(g) {
    const dot = kind => Dom.make("span", `dot ${kind}`);
    const text = Dom.make("div");
    let play = null;
    if (!g.watching) {
      text.append(dot(""), "Not watching the game. ",
        Dom.make("span", "detail", "Turn it on in Settings to look up each boss kill's logs."));
    } else if (g.pending) {
      const what = g.pending.tries
        ? `No log has the ${g.pending.boss} kill yet. Looking again at ${Format.clock(g.pending.due)}.`
        : `${g.pending.boss} down. Looking up the raid's logs at ${Format.clock(g.pending.due)}.`;
      text.append(dot("wait"), what);
    } else if (g.gameRunning) {
      text.append(dot("on"), "WoW Forever is running. ", Dom.make("span", "detail", g.combatLog
        ? `Reading ${g.combatLog.name} for boss kills.`
        : "Boss kills show up once the game writes a combat log in a raid."));
    } else {
      text.append(dot(""), "Waiting for WoW Forever. ",
        Dom.make("span", "detail", "When it starts, the app syncs and then watches for boss kills."));
      play = Dom.make("button", "", "Play WoW Forever");
      play.addEventListener("click", () => this.api.play());
    }
    Dom.byId("game-line").replaceChildren(...[text, play].filter(Boolean));
  }

  renderDelivery(s) {
    const box = Dom.byId("logs-delivery");
    const f = s.folder;
    const file = s.warcraftLogs.lastGood && s.warcraftLogs.lastGood.file;
    if (!f.addonFound) {
      box.replaceChildren("The Crusade addon wasn't found. Choose your WoW Forever folder in Settings.");
      return;
    }
    if (!f.logsReady) {
      box.replaceChildren(Dom.make("b", "", `Addon ${f.addonVersion || ""} `), "can't take Warcraft Logs data.");
      return;
    }
    if (file && file.at) {
      const sent = Format.when(file.at * 1000);
      box.replaceChildren(Dom.make("b", "", "Sent to the addon "),
        file.reason === "written" ? `${sent}. Type /reload in game to load it.` : `${sent}. Nothing new since then.`);
      return;
    }
    box.replaceChildren(Dom.make("b", "", `Addon ${f.addonVersion || ""} `), "is ready for Warcraft Logs data.");
  }
}

class OverviewView {
  constructor(api, navigation) {
    this.navigation = navigation;
    this.armory = new ArmoryCard(api);
    this.logs = new LogsCard(api);
  }

  render(s) {
    this.renderBlockers(s);
    this.armory.render(s);
    this.logs.render(s);
    this.renderLog(s);
  }

  renderBlockers(s) {
    const box = Dom.byId("blocker");
    box.classList.toggle("hidden", s.blockers.length === 0);
    if (!s.blockers.length) return;
    const view = s.folder.addonFound ? "keys" : "settings";
    const button = Dom.make("button", "primary", view === "keys" ? "Open API Keys" : "Open Settings");
    button.addEventListener("click", () => this.navigation.show(view));
    const list = Dom.make("ul", "notice-list");
    list.append(...s.blockers.map(text => Dom.make("li", "", text)));
    box.replaceChildren(list, button);
  }

  renderLog(s) {
    Dom.fill("log", [...s.log].reverse().map(entry => {
      const item = Dom.make("li", entry.level);
      item.append(Dom.make("span", "time", Format.clock(entry.time)), Dom.make("span", "text", entry.text));
      return item;
    }));
  }
}

class ReportsView {
  constructor(api) {
    this.api = api;
    this.input = Dom.byId("report-link");
    this.status = Dom.byId("add-report-status");
    Dom.byId("add-report-form").addEventListener("submit", event => {
      event.preventDefault();
      this.add();
    });
  }

  async add() {
    const button = Dom.byId("add-report");
    button.disabled = true;
    Dom.status(this.status, "", "Looking it up on Warcraft Logs...");
    const result = await this.api.addReport(this.input.value);
    button.disabled = false;
    if (!result.ok) {
      Dom.status(this.status, "bad", result.error);
      return;
    }
    this.input.value = "";
    Dom.status(this.status, "ok", result.message);
  }

  render(s) {
    const reports = s.warcraftLogs.reports;
    Dom.byId("reports-note").textContent = reports.length
      ? `${reports.length} raid reports since December 1, newest first. Click a report to open it on Warcraft Logs.`
      : "No raid reports yet. They show here after the first Warcraft Logs sync.";
    Dom.fill("report-rows", reports.map(r => this.row(r)));
  }

  row(r) {
    const title = Dom.make("button", "report-title", r.title || r.code);
    title.title = `Open ${r.code} on Warcraft Logs`;
    title.addEventListener("click", () => this.api.openReport(r.code));
    const date = Dom.make("td", "date", Format.day(r.t * 1000));
    date.append(Dom.make("div", "sub", Format.clock(r.t * 1000)));
    const row = Dom.make("tr");
    row.append(date, Dom.make("td", "", r.raids.join(", ")), Dom.make("td"), Dom.make("td", "", r.by),
      Dom.make("td", "num", Format.number(r.pulls)), Dom.make("td", "num", Format.number(r.kills)),
      Dom.make("td", "num", Format.number(r.loot)));
    row.children[2].append(title);
    return row;
  }
}

class KeyForm {
  /**
   * @param {object} api
   * @param {string} service "battlenet" or "warcraftlogs"; the form's element ids start with it
   * @param {string} name the service as people know it
   */
  constructor(api, service, name) {
    this.api = api;
    this.service = service;
    this.name = name;
    this.clientId = Dom.byId(`${service}-id`);
    this.clientSecret = Dom.byId(`${service}-secret`);
    this.status = Dom.byId(`${service}-status`);
    this.clientIdEdited = false;
    Dom.byId(`${service}-form`).addEventListener("submit", event => {
      event.preventDefault();
      this.save();
    });
    this.clientId.addEventListener("input", () => {
      this.clientIdEdited = true;
    });
  }

  async save() {
    const button = Dom.byId(`${this.service}-save`);
    button.disabled = true;
    Dom.status(this.status, "", `Checking with ${this.name}...`);
    const result = await this.api.saveKeys(this.service, {
      clientId: this.clientId.value,
      clientSecret: this.clientSecret.value,
    });
    button.disabled = false;
    if (!result.ok) {
      Dom.status(this.status, "bad", result.error);
      return;
    }
    this.clientSecret.value = "";
    this.clientIdEdited = false;
    Dom.status(this.status, "ok", `Saved. ${this.name} accepted the keys.`);
  }

  render(keys) {
    if (!this.clientIdEdited && document.activeElement !== this.clientId) this.clientId.value = keys.clientId || "";
    this.clientSecret.placeholder = keys.saved ? "Saved. Enter a new secret to replace it." : "";
    if (!this.status.textContent && keys.saved) Dom.status(this.status, "ok", "Keys saved.");
  }
}

class SettingsView {
  constructor(api) {
    this.api = api;
    this.keyForms = {
      battlenet: new KeyForm(api, "battlenet", "Battle.net"),
      warcraftlogs: new KeyForm(api, "warcraftlogs", "Warcraft Logs"),
    };
    this.bind();
  }

  bind() {
    const update = patch => this.api.updateSettings(patch);
    Dom.byId("browse-folder").addEventListener("click", () => this.browse());
    Dom.byId("open-battlenet").addEventListener("click", () => this.api.openLink("battlenetKeys"));
    Dom.byId("open-warcraftlogs").addEventListener("click", () => this.api.openLink("warcraftlogsKeys"));
    Dom.byId("auto-sync").addEventListener("change", e => update({ autoSyncHours: Number(e.target.value) }));
    Dom.byId("watch-game").addEventListener("change", e => update({ watchGame: e.target.checked }));
    Dom.byId("kill-grace").addEventListener("change", e => update({ killGraceMinutes: Number(e.target.value) }));
    Dom.byId("notify-kills").addEventListener("change", e => update({ notifyKills: e.target.checked }));
    Dom.byId("blue-to-addon").addEventListener("change", e => update({ blueToAddon: e.target.checked }));
    Dom.byId("keep-in-tray").addEventListener("change", e => update({ keepInTray: e.target.checked }));
    Dom.byId("start-with-windows").addEventListener("change", e => update({ startWithWindows: e.target.checked }));
  }

  async browse() {
    const result = await this.api.browseFolder();
    if (result && !result.ok) Dom.status(Dom.byId("folder-status"), "bad", result.error);
  }

  render(s) {
    this.renderFolder(s.folder);
    Object.entries(this.keyForms).forEach(([service, form]) => form.render(s.keys[service]));
    Dom.byId("auto-sync").value = String(s.settings.autoSyncHours);
    Dom.byId("watch-game").checked = s.settings.watchGame;
    Dom.byId("kill-grace").value = String(s.settings.killGraceMinutes);
    Dom.byId("kill-grace").disabled = !s.settings.watchGame;
    Dom.byId("notify-kills").checked = s.settings.notifyKills;
    Dom.byId("blue-to-addon").checked = s.settings.blueToAddon;
    Dom.byId("keep-in-tray").checked = s.settings.keepInTray;
    Dom.byId("start-with-windows").checked = s.settings.startWithWindows;
  }

  renderFolder(f) {
    Dom.byId("folder-path").textContent = f.root || "Not chosen yet";
    const status = Dom.byId("folder-status");
    if (!f.root) return Dom.status(status, "warn", "Choose the folder WoW Forever is installed in.");
    if (!f.found) return Dom.status(status, "bad", "This folder doesn't exist anymore.");
    if (!f.addonFound) return Dom.status(status, "bad", "The Crusade addon isn't installed in this WoW Forever folder.");
    const version = f.addonVersion || "";
    if (!f.armoryReady) {
      return Dom.status(status, "warn", `Crusade addon ${version} found. It can't take Armory data until it's updated.`);
    }
    if (!f.logsReady) {
      return Dom.status(status, "warn", `Crusade addon ${version} found. It can't take Warcraft Logs data.`);
    }
    return Dom.status(status, "ok", `Crusade addon ${version} found and ready for Armory and Warcraft Logs data.`);
  }
}

class UpdatesView {
  static BUSY = ["source", "checking", "downloading", "ready"];

  constructor(api) {
    this.api = api;
    Dom.byId("check-updates").addEventListener("click", () => this.check());
    Dom.byId("install-update").addEventListener("click", () => api.installUpdate());
    Dom.byId("update-ready").addEventListener("click", () => api.installUpdate());
  }

  async check() {
    Dom.status(Dom.byId("update-status"), "", "Checking for a new version...");
    this.render(await this.api.checkUpdates());
  }

  render(u) {
    if (!u) return;
    const ready = u.state === "ready";
    Dom.byId("update-ready").classList.toggle("hidden", !ready);
    Dom.byId("update-ready-text").textContent = ready ? `Restart to get version ${u.next}` : "";
    Dom.byId("install-update").classList.toggle("hidden", !ready);
    Dom.byId("check-updates").disabled = UpdatesView.BUSY.includes(u.state);
    const [kind, text] = UpdatesView.describe(u);
    Dom.status(Dom.byId("update-status"), kind, text);
  }

  static describe(u) {
    switch (u.state) {
      case "source": return ["", "This copy runs from the source folder, so it doesn't update itself."];
      case "waiting": return ["", `Version ${u.version}. The first check runs shortly after the app starts.`];
      case "checking": return ["", "Checking for a new version..."];
      case "current": return ["ok", `You have the latest version (${u.version}). Checked ${Format.when(u.checkedAt)}.`];
      case "downloading": return ["", `Downloading version ${u.next}... ${u.percent}%`];
      case "ready": return ["ok", `Version ${u.next} is ready. Restart the app to update.`];
      case "failed": return ["bad", `Couldn't check for updates: ${u.error}`];
      default: return ["", ""];
    }
  }
}

class CompanionWindow {
  constructor(api) {
    this.api = api;
    this.navigation = new Navigation();
    this.overview = new OverviewView(api, this.navigation);
    this.reports = new ReportsView(api);
    this.settings = new SettingsView(api);
    this.updates = new UpdatesView(api);
    this.blue = new BluePostsView(api, this.navigation);
    this.popup = new NewPostPopup(post => this.blue.open(post.id));
    window.showView = view => this.navigation.show(view);
    window.showBluePopup = () => this.blue.posts.length && this.popup.show(this.blue.posts[0]);
  }

  async start() {
    this.navigation.show("overview");
    this.api.onChange(snapshot => this.render(snapshot));
    this.api.onNewBluePost((post, count) => this.popup.show(post, count));
    this.api.onOpenBluePost(id => {
      this.popup.hide();
      this.blue.open(id);
    });
    this.render(await this.api.snapshot());
    setInterval(async () => this.render(await this.api.snapshot()), 60000);
  }

  render(snapshot) {
    Dom.byId("version").textContent = `Version ${snapshot.version}`;
    this.overview.render(snapshot);
    this.reports.render(snapshot);
    this.settings.render(snapshot);
    this.updates.render(snapshot.updates);
    this.blue.render(snapshot);
  }
}

new CompanionWindow(window.companion).start();
