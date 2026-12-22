// MCP Browser Bridge: background script.
// Keeps a WebSocket open to the local MCP server and runs the commands it
// sends, in the tabs of Claude's own tab group only.

const PORT = 8765; // must match FIREFOX_MCP_PORT on the server (default 8765)
const RETRY_MS = 2000;
const GROUP_TITLE = "Claude";
const MAX_IMAGE_EDGE = 1400; // larger screenshots only get shrunk before Claude sees them

let ws = null;
let paused = false;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- connection ----------

function showStatus() {
  const on = !!ws && ws.readyState === WebSocket.OPEN;
  browser.browserAction.setBadgeText({ text: paused ? "stop" : on ? "on" : "" });
  browser.browserAction.setBadgeBackgroundColor({ color: paused ? "#c62828" : "#2e7d32" });
  browser.browserAction.setTitle({
    title: "MCP Browser Bridge: " + (paused ? "Claude is stopped" : on ? "connected" : "not connected") + "\nClick for the chat sidebar, right-click to " + (paused ? "resume" : "stop") + " Claude",
  });
  browser.menus.update("toggle-pause", { title: paused ? "Resume Claude" : "Stop Claude" }).catch(() => {});
}

// ---------- chat sidebar and toolbar button ----------

// claude.ai itself, loaded as an ordinary page with the user's normal sign-in.
// The extension doesn't read or change anything in it.
const CHAT_URL = "https://claude.ai/new";
browser.sidebarAction.setPanel({ panel: CHAT_URL });

browser.menus.create({ id: "toggle-pause", title: "Stop Claude", contexts: ["browser_action"] });
browser.menus.onClicked.addListener((info) => {
  if (info.menuItemId === "toggle-pause") togglePause();
});
// toggle() only works directly inside the click, so nothing may be awaited first.
browser.browserAction.onClicked.addListener(() => browser.sidebarAction.toggle());

// Firefox makes each WebSocket retry after a failure wait longer, up to a minute.
// A plain request has no such penalty, so check that the server is up first.
async function connect() {
  for (;;) {
    try {
      await fetch(`http://127.0.0.1:${PORT}/`, { cache: "no-store" });
      break;
    } catch {
      await sleep(RETRY_MS);
    }
  }
  ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
  ws.onopen = showStatus;
  ws.onclose = () => {
    showStatus();
    setTimeout(connect, RETRY_MS);
  };
  ws.onerror = () => {}; // onclose follows and schedules the retry
  ws.onmessage = async (event) => {
    const socket = event.target;
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    const reply = { id: msg.id };
    try {
      const handler = Object.hasOwn(handlers, msg.method) && handlers[msg.method];
      if (!handler) throw new Error(`Unknown method: ${msg.method}`);
      if (paused && msg.method !== "ping") {
        throw new Error("The user pressed Stop in Firefox. Do not retry; tell them you stopped, and that they can click Resume on the page, or right-click the extension's toolbar button to continue.");
      }
      reply.result = await handler(msg.params || {});
    } catch (err) {
      reply.error = String((err && err.message) || err);
    }
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(reply));
  };
}

async function togglePause() {
  paused = !paused;
  showStatus();
  for (const id of claudeTabs) overlay(id, paused ? "paused" : "active");
}
browser.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type === "toggle-pause" && sender.id === browser.runtime.id) togglePause();
});

// ---------- Claude's tab group ----------

const claudeTabs = new Set();
const canGroup = typeof browser.tabs.group === "function"; // Firefox 139+

async function groupId() {
  if (!canGroup || !browser.tabGroups) return null;
  for (const id of claudeTabs) {
    const t = await browser.tabs.get(id).catch(() => null);
    if (t && t.groupId > -1) return t.groupId;
  }
  return null;
}

async function adopt(tabId) {
  if (claudeTabs.has(tabId)) return;
  const existing = await groupId();
  claudeTabs.add(tabId);
  if (!canGroup) return;
  try {
    const id = await browser.tabs.group(existing === null ? { tabIds: [tabId] } : { tabIds: [tabId], groupId: existing });
    if (existing === null) await browser.tabGroups?.update(id, { title: GROUP_TITLE, color: "orange" });
  } catch (e) {
    console.warn("Could not group tab", e); // e.g. pinned tabs; still usable
  }
}

// After the extension reloads or Firefox restarts, pick the group up again.
async function recoverGroup() {
  if (!canGroup || !browser.tabGroups) return;
  for (const g of await browser.tabGroups.query({ title: GROUP_TITLE })) {
    for (const t of await browser.tabs.query({ groupId: g.id })) claudeTabs.add(t.id);
  }
}
const ready = recoverGroup().catch(() => {});

browser.tabs.onCreated.addListener((tab) => {
  if (claudeTabs.has(tab.openerTabId)) adopt(tab.id);
});
browser.tabs.onRemoved.addListener((id) => {
  claudeTabs.delete(id);
  network.delete(id);
});
browser.tabs.onUpdated.addListener((id, change) => {
  // The user dragging a tab into or out of the group hands it over or takes it back.
  if (change.groupId === undefined) return;
  if (change.groupId === -1) {
    if (claudeTabs.delete(id)) overlay(id, "hidden");
  } else {
    groupId().then((g) => g !== null && g === change.groupId && claudeTabs.add(id));
  }
});

async function tab(tabId) {
  await ready;
  if (typeof tabId !== "number") throw new Error("tabId is required. Call tabs_context_mcp to get one.");
  const t = await browser.tabs.get(tabId).catch(() => null);
  if (!t) throw new Error(`Tab ${tabId} doesn't exist any more. Call tabs_context_mcp for the current tabs.`);
  if (!claudeTabs.has(tabId)) {
    throw new Error(`Tab ${tabId} belongs to the user, not to Claude's tab group. Open your own with tabs_create_mcp, or, only if the user asked you to work in that tab, call tabs_use_mcp first.`);
  }
  if (t.discarded) {
    await browser.tabs.reload(tabId);
    await waitForLoad(tabId);
  }
  return t;
}

const tabInfo = (t) => ({ tabId: t.id, title: t.title, url: t.url, active: t.active, ...(t.status === "complete" ? {} : { status: t.status }) });

function waitForLoad(tabId, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      browser.tabs.onUpdated.removeListener(listener);
      resolve();
    };
    const listener = (id, change) => id === tabId && change.status === "complete" && done();
    const timer = setTimeout(done, timeoutMs);
    browser.tabs.onUpdated.addListener(listener);
    browser.tabs.get(tabId).then((t) => t.status === "complete" && done(), done);
  });
}

// ---------- talking to the page script ----------

const GONE = /disconnected|destroyed|closed|unloaded|navigat|actor|abort/i;

async function exec(tabId, frameId, details) {
  try {
    return (await browser.tabs.executeScript(tabId, { frameId, matchAboutBlank: true, runAt: "document_start", ...details }))[0];
  } catch (e) {
    if (/missing host permission|cannot access|permission/i.test(e.message)) {
      const t = await browser.tabs.get(tabId);
      throw new Error(`Firefox doesn't let extensions work on this page (${t.url}). That covers about: pages, addons.mozilla.org and a few other protected sites.`);
    }
    throw e;
  }
}

async function inject(tabId, frameId) {
  const there = await exec(tabId, frameId, { code: "typeof __mcp === 'object'" });
  if (!there) await exec(tabId, frameId, { file: "content.js" });
}

async function run(tabId, frameId, name, params) {
  await inject(tabId, frameId);
  const out = await exec(tabId, frameId, { code: `__mcp.run(${JSON.stringify(name)}, ${JSON.stringify(params || {})})` });
  if (!out) throw new Error("The page went away before answering.");
  if (out.error) throw new Error(out.error);
  return out.ok;
}

// Hook each new document early, so its console output and dialogs are caught.
browser.webNavigation.onCommitted.addListener(({ tabId, frameId }) => {
  if (claudeTabs.has(tabId)) inject(tabId, frameId).catch(() => {});
});

function overlay(tabId, state) {
  return run(tabId, 0, "overlay", { state }).catch(() => {});
}

// Refs from frames look like "f12_ref_3"; the main page's are plain "ref_3".
function splitRef(ref) {
  const m = /^(?:f(\d+)_)?(ref_\d+)$/.exec(ref || "");
  if (!m) throw new Error(`"${ref}" is not a valid element reference.`);
  return { frameId: Number(m[1] || 0), ref: m[2] };
}
const markRefs = (text, frameId) => (frameId ? text.replace(/\[(ref_\d+)\]/g, `[f${frameId}_$1]`) : text);

async function locate(tabId, p) {
  if (p.ref) return splitRef(p.ref);
  const f = await imageFactor(tabId);
  let at = { frameId: 0, x: p.coordinate[0] / f, y: p.coordinate[1] / f };
  for (;;) {
    const next = await run(tabId, at.frameId, "descend", { x: at.x, y: at.y });
    if (!next) return at;
    at = next;
  }
}

async function focusedFrame(tabId) {
  let frameId = 0;
  for (;;) {
    const next = await run(tabId, frameId, "descend", { focus: true }).catch(() => null);
    if (!next) return frameId;
    frameId = next.frameId;
  }
}

const frameIds = async (tabId) => (await browser.webNavigation.getAllFrames({ tabId })).map((f) => f.frameId).sort((a, b) => a - b);

// Runs one action, then waits for anything it set off and reports it.
async function act(tabId, frameId, name, params) {
  overlay(tabId, "active");
  const before = await browser.tabs.get(tabId);
  let result = {};
  let died = false;
  try {
    result = await run(tabId, frameId, name, params);
  } catch (e) {
    if (!GONE.test(e.message)) throw e;
    died = true;
  }
  const opened = [];
  if (result.openUrl) opened.push(result.openUrl);
  delete result.openUrl;
  await sleep(name === "hover" || name === "scroll" ? 100 : 250);
  if (!died) {
    const after = await exec(tabId, frameId, { code: "typeof __mcp === 'object' ? __mcp.run('aftermath') : null" }).catch(() => null);
    if (after?.ok?.dialogs.length) result.dialogs = after.ok.dialogs;
    opened.push(...(after?.ok?.popups || []));
  }
  let now = await browser.tabs.get(tabId).catch(() => null);
  if (!now) return { ...result, tabClosed: true };
  if (now.status !== "complete") {
    await waitForLoad(tabId, 15000);
    now = await browser.tabs.get(tabId);
  }
  if (now.url !== before.url) result.navigatedTo = now.url;
  for (const url of opened) {
    const t = await browser.tabs.create({ url, openerTabId: tabId, active: true });
    await adopt(t.id);
    await waitForLoad(t.id);
    (result.openedTabs ||= []).push(tabInfo(await browser.tabs.get(t.id)));
  }
  if (result.on) result.on = markRefs(result.on, frameId);
  if (result.focus) result.focus = markRefs(result.focus, frameId);
  return result;
}

// ---------- screenshots ----------

const factorOf = (m) => Math.min(1, MAX_IMAGE_EDGE / Math.max(m.width, m.height));

// Screenshot pixels per CSS pixel. Coordinates from Claude are in screenshot pixels.
async function imageFactor(tabId) {
  return factorOf(await run(tabId, 0, "metrics"));
}

async function capture(tabId, { region, scale = 1, keepOverlay } = {}) {
  const m = await run(tabId, 0, "metrics");
  const f = factorOf(m);
  if (!keepOverlay) await overlay(tabId, paused ? "paused" : "hidden");
  try {
    const css = region
      ? { x: region[0] / f, y: region[1] / f, width: (region[2] - region[0]) / f, height: (region[3] - region[1]) / f }
      : { x: 0, y: 0, width: m.width, height: m.height };
    if (!(css.width > 0 && css.height > 0)) throw new Error("region must be [x0, y0, x1, y1] with x1 > x0 and y1 > y0.");
    const zoom = region ? Math.min(4, 1200 / Math.max(css.width, css.height)) : f;
    // rect is relative to the document, so add the scroll position.
    const url = await browser.tabs.captureTab(tabId, {
      format: "jpeg", quality: 80, scale: zoom * scale,
      rect: { x: css.x + m.scrollX, y: css.y + m.scrollY, width: css.width, height: css.height },
    });
    return {
      mimeType: "image/jpeg", data: url.slice(url.indexOf(",") + 1),
      frame: { width: Math.round(m.width * f), height: Math.round(m.height * f) },
    };
  } finally {
    if (!keepOverlay) overlay(tabId, "active");
  }
}

// Draws a click marker, label and progress bar on one recorded frame.
async function annotate({ data, frame, label, point, from, progress, options = {} }) {
  const img = new Image();
  img.src = "data:image/jpeg;base64," + data;
  await img.decode();
  const c = document.createElement("canvas");
  const s = Math.min(1, 800 / img.width);
  c.width = Math.round(img.width * s);
  c.height = Math.round(img.height * s);
  const g = c.getContext("2d");
  g.drawImage(img, 0, 0, c.width, c.height);
  const k = c.width / frame.width;
  if (from && point && options.showDragPaths !== false) {
    g.strokeStyle = "#e53935";
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(from[0] * k, from[1] * k);
    g.lineTo(point[0] * k, point[1] * k);
    g.stroke();
  }
  if (point && options.showClickIndicators !== false) {
    g.beginPath();
    g.arc(point[0] * k, point[1] * k, 14, 0, 7);
    g.fillStyle = "rgba(255,120,30,.35)";
    g.fill();
    g.strokeStyle = "#ff781e";
    g.lineWidth = 3;
    g.stroke();
  }
  if (label && options.showActionLabels !== false) {
    g.font = "600 14px system-ui, sans-serif";
    const w = Math.min(c.width - 20, g.measureText(label).width + 20);
    g.fillStyle = "rgba(20,20,20,.85)";
    g.fillRect(10, 10, w, 28);
    g.fillStyle = "#fff";
    g.fillText(label, 20, 29, w - 20);
  }
  if (options.showProgressBar !== false) {
    g.fillStyle = "#ff781e";
    g.fillRect(0, c.height - 4, c.width * progress, 4);
  }
  const url = c.toDataURL("image/jpeg", 0.92);
  return { data: url.slice(url.indexOf(",") + 1) };
}

// ---------- network log ----------

const network = new Map(); // tabId -> { host, items }

function hostOf(url) {
  try { return new URL(url).host; } catch { return ""; }
}

function record(d) {
  if (!claudeTabs.has(d.tabId)) return;
  let entry = network.get(d.tabId);
  if (d.type === "main_frame" && (!entry || entry.host !== hostOf(d.url))) entry = null;
  if (!entry) network.set(d.tabId, (entry = { host: hostOf(d.type === "main_frame" ? d.url : d.documentUrl || d.url), items: new Map() }));
  entry.items.set(d.requestId, { method: d.method, url: d.url, type: d.type, status: "pending", started: d.timeStamp });
  if (entry.items.size > 1000) entry.items.delete(entry.items.keys().next().value);
}

function finish(d, status) {
  const item = network.get(d.tabId)?.items.get(d.requestId);
  if (!item) return;
  item.status = status;
  item.ms = Math.round(d.timeStamp - item.started);
}

const everything = { urls: ["<all_urls>"] };
browser.webRequest.onBeforeRequest.addListener(record, everything);
browser.webRequest.onCompleted.addListener((d) => finish(d, d.statusCode), everything);
browser.webRequest.onErrorOccurred.addListener((d) => finish(d, `failed: ${d.error}`), everything);

// ---------- commands from the server ----------

const CLICKS = { left_click: { count: 1 }, right_click: { button: "right" }, double_click: { count: 2 }, triple_click: { count: 3 } };
const MOD_ALIASES = { control: "ctrl", cmd: "meta", command: "meta", win: "meta", windows: "meta", option: "alt" };

const handlers = {
  async ping() {
    return { ok: true, version: browser.runtime.getManifest().version, firefox: (await browser.runtime.getBrowserInfo()).version };
  },

  async tabs_context({ createIfEmpty, includeUserTabs }) {
    await ready;
    if (createIfEmpty && !claudeTabs.size) await handlers.tabs_create({});
    const all = await browser.tabs.query({});
    const out = { claudeTabs: all.filter((t) => claudeTabs.has(t.id)).map(tabInfo) };
    if (includeUserTabs) out.userTabs = all.filter((t) => !claudeTabs.has(t.id)).map(tabInfo);
    else out.otherTabs = `${all.length - out.claudeTabs.length} tabs belong to the user (includeUserTabs lists them)`;
    return out;
  },

  async tabs_create({ url }) {
    await ready;
    const t = await browser.tabs.create({ active: true });
    await adopt(t.id);
    if (url) return handlers.navigate({ tabId: t.id, url });
    return tabInfo(await browser.tabs.get(t.id));
  },

  async tabs_use({ tabId }) {
    await ready;
    await browser.tabs.get(tabId);
    await adopt(tabId);
    for (const id of await frameIds(tabId)) await inject(tabId, id).catch(() => {});
    overlay(tabId, "active");
    return tabInfo(await browser.tabs.get(tabId));
  },

  async tabs_close({ tabId }) {
    await tab(tabId);
    await browser.tabs.remove(tabId);
    return { closed: tabId };
  },

  async navigate({ tabId, url }) {
    if (tabId === undefined) {
      const { claudeTabs: mine } = await handlers.tabs_context({ createIfEmpty: true });
      tabId = mine[0].tabId;
    }
    await tab(tabId);
    const started = new Promise((resolve) => {
      const l = (d) => {
        if (d.tabId !== tabId || d.frameId !== 0) return;
        for (const ev of ["onCommitted", "onErrorOccurred", "onHistoryStateUpdated", "onReferenceFragmentUpdated"]) browser.webNavigation[ev].removeListener(l);
        resolve(d);
      };
      for (const ev of ["onCommitted", "onErrorOccurred", "onHistoryStateUpdated", "onReferenceFragmentUpdated"]) browser.webNavigation[ev].addListener(l);
      setTimeout(() => l({ tabId, frameId: 0, slow: true }), 20000);
    });
    if (url === "back") await browser.tabs.goBack(tabId);
    else if (url === "forward") await browser.tabs.goForward(tabId);
    else if (url === "reload") await browser.tabs.reload(tabId);
    else {
      const local = /^(localhost|127\.|\[::1\])/i.test(url) || /^[^/]+\.(local|test|localhost)(:|\/|$)/i.test(url);
      const full = /^(about:|[a-z][a-z0-9+.-]*:\/\/)/i.test(url) ? url : (local ? "http://" : "https://") + url;
      if (!/^(https?:|about:blank)/i.test(full)) throw new Error("Only http and https addresses can be opened.");
      await browser.tabs.update(tabId, { url: full });
    }
    const how = await started;
    await waitForLoad(tabId);
    overlay(tabId, "active");
    const info = tabInfo(await browser.tabs.get(tabId));
    if (how.error && !/abort/i.test(how.error)) info.error = `The page may not have loaded: ${how.error}`;
    if (how.slow) info.note = "No page load was seen within 20 seconds.";
    return info;
  },

  async read_page({ tabId, filter, depth, ref_id }) {
    await tab(tabId);
    overlay(tabId, "active");
    const read = async (frameId, params) => {
      const { lines } = await run(tabId, frameId, "readPage", params);
      const out = [];
      for (const line of lines) {
        const m = /^\u0000FRAME:(\d+):(\d+)\u0000$/.exec(line);
        if (!m) { out.push(markRefs(line, frameId)); continue; }
        const inner = await read(Number(m[1]), { filter, depth }).catch(() => ["(this frame can't be read)"]);
        out.push(...inner.map((l) => "  ".repeat(Number(m[2])) + l));
      }
      return out;
    };
    const start = ref_id ? splitRef(ref_id) : { frameId: 0 };
    const lines = await read(start.frameId, { filter, depth, ref_id: start.ref });
    const t = await browser.tabs.get(tabId);
    const m = await run(tabId, 0, "metrics");
    const f = factorOf(m);
    return { title: t.title, url: t.url, viewport: `${Math.round(m.width * f)}x${Math.round(m.height * f)}`, tree: lines.join("\n") };
  },

  async get_page_text({ tabId }) {
    await tab(tabId);
    const main = await run(tabId, 0, "pageText");
    if (main.text.length < 200) {
      // Mostly a shell around a frame: include what the frames say.
      for (const id of await frameIds(tabId)) {
        if (!id) continue;
        const inner = await run(tabId, id, "pageText").catch(() => null);
        if (inner?.text) main.text += `\n\n[frame ${inner.url}]\n${inner.text}`;
      }
    }
    return main;
  },

  async find({ tabId, query }) {
    await tab(tabId);
    const hits = [];
    for (const id of await frameIds(tabId)) {
      const found = await run(tabId, id, "find", { query }).catch(() => []);
      hits.push(...found.map((h) => ({ score: h.score, line: markRefs(h.line, id) })));
    }
    return hits.sort((a, b) => b.score - a.score).map((h) => h.line);
  },

  async computer(p) {
    const { tabId, action } = p;
    await tab(tabId);
    if (CLICKS[action] || action === "hover") {
      if (!p.ref && !p.coordinate) throw new Error(`${action} needs a coordinate or a ref.`);
      const at = await locate(tabId, p);
      const modifiers = (p.modifiers || "").toLowerCase().split("+").filter(Boolean).map((m) => MOD_ALIASES[m] || m);
      return act(tabId, at.frameId, action === "hover" ? "hover" : "click", { ...at, ...CLICKS[action], modifiers, dialog: p.dialog });
    }
    if (action === "type" || action === "key") {
      if (typeof p.text !== "string") throw new Error(`${action} needs text.`);
      if (action === "key" && /^(ctrl|cmd|control)\+(r|f5)$|^f5$/i.test(p.text.trim())) return handlers.navigate({ tabId, url: "reload" });
      return act(tabId, await focusedFrame(tabId), action, { text: p.text, repeat: p.repeat, dialog: p.dialog });
    }
    if (action === "scroll") {
      const at = await locate(tabId, { coordinate: p.coordinate || (await centre(tabId)) });
      return act(tabId, at.frameId, "scroll", { x: at.x, y: at.y, direction: p.scroll_direction || "down", amount: p.scroll_amount });
    }
    if (action === "scroll_to") {
      const { frameId, ref } = splitRef(p.ref);
      return { on: markRefs((await run(tabId, frameId, "scrollTo", { ref })).on, frameId) };
    }
    if (action === "left_click_drag") {
      if (!p.start_coordinate || !p.coordinate) throw new Error("left_click_drag needs start_coordinate and coordinate.");
      const a = await locate(tabId, { coordinate: p.start_coordinate });
      const f = await imageFactor(tabId);
      const dx = (p.coordinate[0] - p.start_coordinate[0]) / f;
      const dy = (p.coordinate[1] - p.start_coordinate[1]) / f;
      return act(tabId, a.frameId, "drag", { x: a.x, y: a.y, toX: a.x + dx, toY: a.y + dy });
    }
    if (action === "screenshot") return capture(tabId, { scale: p.scale });
    if (action === "zoom") {
      if (!p.region) throw new Error("zoom needs a region.");
      return capture(tabId, { region: p.region, scale: p.scale });
    }
    throw new Error(`Unknown action: ${action}`);
  },

  async form_input({ tabId, ref, value, dialog }) {
    await tab(tabId);
    const at = splitRef(ref);
    const out = await act(tabId, at.frameId, "formInput", { ref: at.ref, value, dialog });
    if (out.now) out.now = markRefs(out.now, at.frameId);
    return out;
  },

  async put_files({ tabId, ref, coordinate, files }) {
    await tab(tabId);
    const at = await locate(tabId, { ref, coordinate });
    return act(tabId, at.frameId, "putFiles", { ref: at.ref, x: at.x, y: at.y, files });
  },

  async javascript({ tabId, text, dialog }) {
    await tab(tabId);
    return act(tabId, 0, "js", { text, dialog });
  },

  async console_messages({ tabId, clear }) {
    await tab(tabId);
    const out = [];
    for (const id of await frameIds(tabId)) out.push(...(await run(tabId, id, "readLogs", { clear }).catch(() => [])));
    return out.sort((a, b) => a.time - b.time);
  },

  async network_requests({ tabId, clear }) {
    await tab(tabId);
    const items = Array.from(network.get(tabId)?.items.values() || []);
    if (clear) network.delete(tabId);
    return items;
  },

  async resize_window({ tabId, width, height }) {
    const t = await tab(tabId);
    await browser.windows.update(t.windowId, { state: "normal" });
    const w = await browser.windows.update(t.windowId, { width: Math.round(width), height: Math.round(height) });
    await sleep(200);
    const m = await run(tabId, 0, "metrics").catch(() => null);
    return { window: `${w.width}x${w.height}`, page: m && `${m.width}x${m.height}` };
  },

  annotate,
};

async function centre(tabId) {
  const m = await run(tabId, 0, "metrics");
  const f = factorOf(m);
  return [(m.width * f) / 2, (m.height * f) / 2];
}

connect();
showStatus();
