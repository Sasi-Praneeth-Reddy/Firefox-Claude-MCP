// MCP Browser Bridge: page script.
// background.js injects this into every frame of the tabs Claude is using, and
// calls __mcp.run(command, params) in it. It lives in the extension's sandbox;
// the page itself only sees the DOM events and the hooks installed at the end.

(() => {
  if (globalThis.__mcp) return;

  const isTop = window === window.top;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const squash = (s, n = 100) => {
    s = String(s || "").replace(/\s+/g, " ").trim();
    return s.length > n ? s.slice(0, n - 1) + "…" : s;
  };

  // ---------- element references ----------

  const refs = new Map(); // "ref_1" -> WeakRef(element)
  const refOf = new WeakMap();
  let refCount = 0;

  function refFor(el) {
    let ref = refOf.get(el);
    if (!ref) {
      ref = "ref_" + ++refCount;
      refOf.set(el, ref);
      refs.set(ref, new WeakRef(el));
    }
    return ref;
  }

  function byRef(ref) {
    const el = refs.get(ref)?.deref();
    if (!el || !el.isConnected) throw new Error(`Element ${ref} is no longer on the page. Call read_page or find again for fresh references.`);
    return el;
  }

  // ---------- describing elements ----------

  const shadowOf = (el) => el.openOrClosedShadowRoot || el.shadowRoot || null;
  const tagOf = (el) => el.localName;

  function childrenOf(el) {
    if (tagOf(el) === "slot") {
      const assigned = el.assignedElements();
      if (assigned.length) return assigned;
    }
    const root = el === overlayHost ? null : shadowOf(el);
    return Array.from((root || el).children);
  }

  function isVisible(el) {
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.visibility === "collapse" || cs.display === "none") return false;
    if (cs.display === "contents") return true;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  const INPUT_ROLES = {
    button: "button", submit: "button", reset: "button", image: "button", checkbox: "checkbox", radio: "radio",
    range: "slider", number: "spinbutton", search: "searchbox", file: "file input", color: "color input",
    date: "date input", time: "time input", month: "month input", week: "week input", "datetime-local": "datetime input",
  };
  const TAG_ROLES = {
    button: "button", select: "combobox", textarea: "textbox", summary: "button", img: "image", nav: "navigation",
    main: "main", header: "banner", footer: "contentinfo", aside: "complementary", form: "form", table: "table",
    tr: "row", td: "cell", th: "columnheader", ul: "list", ol: "list", li: "listitem", dialog: "dialog", option: "option",
    article: "article", section: "region", iframe: "iframe", label: "label", p: "paragraph", video: "video", audio: "audio",
    h1: "heading", h2: "heading", h3: "heading", h4: "heading", h5: "heading", h6: "heading",
  };

  function roleOf(el) {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit.trim().split(/\s+/)[0];
    const tag = tagOf(el);
    if (tag === "a") return el.hasAttribute("href") ? "link" : "generic";
    if (tag === "input") return INPUT_ROLES[el.type] || "textbox";
    if (el.isContentEditable && !el.parentElement?.isContentEditable) return "textbox";
    return TAG_ROLES[tag] || "generic";
  }

  const INTERACTIVE_ROLES = new Set(
    "button link textbox searchbox combobox checkbox radio switch slider spinbutton tab menuitem menuitemcheckbox menuitemradio option treeitem listbox".split(" ")
  );

  function isInteractive(el) {
    const tag = tagOf(el);
    if (tag === "input") return el.type !== "hidden";
    if (["button", "select", "textarea", "summary"].includes(tag)) return true;
    if (tag === "option") return false; // listed on its <select>
    if (INTERACTIVE_ROLES.has(roleOf(el))) return true;
    if (el.hasAttribute("onclick")) return true;
    const ti = el.getAttribute("tabindex");
    return ti !== null && Number(ti) >= 0;
  }

  const ownText = (el) =>
    squash(Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.data).join(" "), 200);

  function nameOf(el) {
    const labelledby = el.getAttribute("aria-labelledby");
    if (labelledby) {
      const text = labelledby.split(/\s+/).map((id) => el.getRootNode().getElementById?.(id)?.textContent || "").join(" ");
      if (text.trim()) return squash(text);
    }
    const aria = el.getAttribute("aria-label");
    if (aria?.trim()) return squash(aria);
    const tag = tagOf(el);
    if (["input", "select", "textarea"].includes(tag)) {
      if (["submit", "button", "reset"].includes(el.type)) return squash(el.value || el.type);
      const label = Array.from(el.labels || []).map((l) => (l.contains(el) ? ownText(l) || l.textContent : l.textContent)).join(" ");
      return squash(label) || squash(el.placeholder) || squash(el.title) || squash(el.alt) || squash(el.name);
    }
    if (tag === "img") return squash(el.alt || el.title);
    if (tag === "iframe") return squash(el.title || el.name);
    if (isInteractive(el) || /^h[1-6]$/.test(tag)) {
      return (
        squash(el.innerText || el.textContent) ||
        squash(el.title) ||
        squash(el.querySelector("img[alt],[aria-label],svg title")?.getAttribute?.("alt") ||
          el.querySelector("[aria-label]")?.getAttribute("aria-label") ||
          el.querySelector("svg title")?.textContent) ||
        squash(el.getAttribute("data-tooltip"))
      );
    }
    return ownText(el) || squash(el.title);
  }

  function describe(el) {
    const tag = tagOf(el);
    let s = roleOf(el);
    const name = nameOf(el);
    if (name) s += ` "${name.replace(/"/g, "'")}"`;
    s += ` [${refFor(el)}]`;
    if (tag === "a" && el.href) s += ` href="${squash(el.getAttribute("href"), 120)}"`;
    if (tag === "input") s += ` type="${el.type}"`;
    if (/^h[1-6]$/.test(tag)) s += ` level=${tag[1]}`;
    if (["input", "textarea"].includes(tag)) {
      if (el.placeholder) s += ` placeholder="${squash(el.placeholder, 60)}"`;
      if (el.type === "password") s += el.value ? " (filled)" : "";
      else if (!["checkbox", "radio", "submit", "button", "file"].includes(el.type) && el.value) s += ` value="${squash(el.value, 120)}"`;
      if (el.type === "file") s += ` files=${el.files.length}${el.multiple ? " multiple" : ""}${el.accept ? ` accept="${el.accept}"` : ""}`;
    }
    if (tag === "select") {
      s += ` value="${squash(Array.from(el.selectedOptions).map((o) => o.text).join(", "))}"`;
      const opts = Array.from(el.options).map((o) => squash(o.text, 40));
      s += ` options=[${opts.slice(0, 25).join(" | ")}${opts.length > 25 ? ` | … ${opts.length - 25} more` : ""}]`;
    }
    const checked = el.type === "checkbox" || el.type === "radio" ? String(el.checked) : el.getAttribute("aria-checked");
    if (checked) s += ` checked=${checked}`;
    for (const a of ["aria-expanded", "aria-selected", "aria-current", "aria-pressed"]) {
      const v = el.getAttribute(a);
      if (v) s += ` ${a.slice(5)}=${v}`;
    }
    if (el.disabled || el.getAttribute("aria-disabled") === "true") s += " disabled";
    return s;
  }

  // ---------- reading ----------

  const SKIP = new Set(["script", "style", "noscript", "template", "head", "meta", "link", "br", "path", "defs"]);

  function readPage({ filter = "all", depth = 15, ref_id }) {
    const interactiveOnly = filter === "interactive";
    const root = ref_id ? byRef(ref_id) : document.body || document.documentElement;
    const lines = [];
    const frames = [];
    const walk = (el, level, shown) => {
      if (SKIP.has(tagOf(el)) || el === overlayHost) return;
      const visible = isVisible(el);
      if (interactiveOnly && !visible && getComputedStyle(el).display === "none") return;
      const isFrame = tagOf(el) === "iframe" || tagOf(el) === "frame";
      const interactive = isInteractive(el);
      let show;
      if (isFrame) show = visible;
      else if (interactiveOnly) show = interactive && (visible || el.type === "file");
      else show = interactive || roleOf(el) !== "generic" || !!ownText(el);
      let next = shown;
      if (show) {
        if (shown >= depth) return;
        lines.push("  ".repeat(interactiveOnly ? 0 : shown) + describe(el) + (visible || isFrame ? "" : " (not visible)"));
        next = shown + 1;
        if (isFrame) {
          let frameId = null;
          try { frameId = browser.runtime.getFrameId(el); } catch {}
          if (frameId > 0) {
            frames.push(frameId);
            lines.push(`\u0000FRAME:${frameId}:${interactiveOnly ? 0 : next}\u0000`);
          }
          return;
        }
      }
      if (tagOf(el) === "svg" || tagOf(el) === "select") return;
      for (const c of childrenOf(el)) walk(c, level + 1, next);
    };
    walk(root, 0, 0);
    return { lines, frames };
  }

  function pageText() {
    const pick = ["article", "main", "[role=main]"].map((s) => document.querySelector(s)).find((e) => e && (e.innerText || "").trim().length > 200);
    const text = ((pick || document.body)?.innerText || "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    return { title: document.title, url: location.href, source: pick ? tagOf(pick) : "body", text };
  }

  function allElements() {
    const out = [];
    const walk = (el) => {
      if (SKIP.has(tagOf(el)) || el === overlayHost) return;
      out.push(el);
      for (const c of childrenOf(el)) walk(c);
    };
    if (document.body) walk(document.body);
    return out;
  }

  const STOP = new Set("a an the of for to in on with that this is are and or containing element field box icon".split(" "));
  const KIND = {
    button: ["button", "menuitem", "tab"], btn: ["button"], link: ["link"], input: ["textbox", "searchbox", "combobox", "spinbutton"],
    textbox: ["textbox", "searchbox"], text: ["textbox"], search: ["searchbox"], bar: ["searchbox", "textbox"], dropdown: ["combobox", "listbox"],
    select: ["combobox", "listbox"], menu: ["menu", "menuitem", "button"], checkbox: ["checkbox", "switch"], toggle: ["switch", "checkbox"],
    radio: ["radio"], heading: ["heading"], title: ["heading"], image: ["image"], picture: ["image"], tab: ["tab"], file: ["file input"],
    upload: ["file input"], form: ["form"], table: ["table"], slider: ["slider"],
  };
  const SYNONYMS = {
    login: ["log in", "sign in", "signin"], signin: ["sign in", "log in", "login"], logout: ["log out", "sign out"], signup: ["sign up", "register", "create account"],
    cart: ["basket", "bag"], delete: ["remove", "trash"], close: ["dismiss", "×"], next: ["continue", "forward"], previous: ["back", "prev"],
    submit: ["send", "save", "continue"], email: ["e-mail"], settings: ["preferences", "options"], profile: ["account"], search: ["find"], menu: ["navigation"],
  };

  function find({ query }) {
    const words = query.toLowerCase().split(/[^\p{L}\p{N}@.$+-]+/u).filter((w) => w && !STOP.has(w));
    const phrase = words.filter((w) => !KIND[w] || w === "search").join(" ");
    const hits = [];
    for (const el of allElements()) {
      const interactive = isInteractive(el);
      const own = ownText(el);
      if (!interactive && !own && roleOf(el) === "generic") continue;
      const role = roleOf(el);
      const name = nameOf(el).toLowerCase();
      const attrs = [el.id, el.getAttribute("name"), el.getAttribute("placeholder"), el.type, el.title, el.getAttribute("data-testid"),
        typeof el.className === "string" ? el.className : ""].join(" ").toLowerCase().replace(/[_-]/g, " ");
      let score = 0;
      let content = 0;
      for (const w of words) {
        const alts = [w, ...(SYNONYMS[w] || [])];
        if (KIND[w]?.includes(role)) score += 3;
        if (alts.some((a) => name.includes(a))) { score += 4; content++; }
        else if (alts.some((a) => attrs.includes(a))) { score += 2; content++; }
      }
      if (phrase && name === phrase) score += 6;
      else if (phrase && phrase.includes(" ") && name.includes(phrase)) score += 3;
      if (!score || (!content && words.some((w) => !KIND[w]))) continue;
      if (interactive) score += 2;
      if (!isVisible(el)) { if (el.type !== "file") continue; }
      if (name.length > 80) score -= 1;
      hits.push({ score, line: describe(el) });
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, 40);
  }

  // ---------- locating a target ----------

  function deepElementFromPoint(x, y) {
    if (overlayParts) overlayParts.bar.style.pointerEvents = "none"; // never click our own Stop button
    let el = document.elementFromPoint(x, y);
    if (overlayParts && overlayParts.bar.style.opacity === "1") overlayParts.bar.style.pointerEvents = "auto";
    while (el) {
      const inner = shadowOf(el)?.elementFromPoint?.(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    return el;
  }

  function frameStep(el, x, y) {
    if (!el || !["iframe", "frame"].includes(tagOf(el))) return null;
    const frameId = browser.runtime.getFrameId(el);
    if (!(frameId > 0)) return null;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return {
      frameId,
      x: x - r.left - el.clientLeft - parseFloat(cs.paddingLeft),
      y: y - r.top - el.clientTop - parseFloat(cs.paddingTop),
    };
  }

  // Which child frame, if any, is under this point / holds the focus?
  function descend({ x, y, focus }) {
    if (focus) return frameStep(document.activeElement, 0, 0);
    return frameStep(deepElementFromPoint(x, y), x, y);
  }

  function resolve(p) {
    if (p.ref) {
      const el = byRef(p.ref);
      el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const r = el.getClientRects()[0] || el.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      // Prefer the innermost element at that point, as a real mouse would.
      const at = deepElementFromPoint(x, y);
      return { el: at && (el.contains(at) || shadowOf(el)?.contains(at)) ? at : el, x, y };
    }
    const el = deepElementFromPoint(p.x, p.y);
    if (!el) throw new Error(`Nothing at (${Math.round(p.x)}, ${Math.round(p.y)}); the point is outside the page.`);
    return { el, x: p.x, y: p.y };
  }

  // ---------- mouse ----------

  let lastHover = null;

  function modifierFlags(mods = []) {
    return { ctrlKey: mods.includes("ctrl"), shiftKey: mods.includes("shift"), altKey: mods.includes("alt"), metaKey: mods.includes("meta") };
  }

  function fire(el, type, x, y, extra = {}) {
    const base = {
      bubbles: !/enter$|leave$/.test(type), cancelable: !/enter$|leave$/.test(type), composed: true, view: window,
      clientX: x, clientY: y, screenX: x + window.mozInnerScreenX, screenY: y + window.mozInnerScreenY, ...extra,
    };
    const Ctor = type.startsWith("pointer") ? PointerEvent : MouseEvent;
    if (Ctor === PointerEvent) Object.assign(base, { pointerId: 1, pointerType: "mouse", isPrimary: true, pressure: extra.buttons ? 0.5 : 0 });
    return el.dispatchEvent(new Ctor(type, base));
  }

  function moveTo(el, x, y, mods) {
    if (lastHover && lastHover !== el && lastHover.isConnected) {
      fire(lastHover, "pointerout", x, y, { relatedTarget: el });
      fire(lastHover, "mouseout", x, y, { relatedTarget: el });
      for (let n = lastHover; n && !n.contains(el); n = n.parentElement) {
        fire(n, "pointerleave", x, y, { relatedTarget: el });
        fire(n, "mouseleave", x, y, { relatedTarget: el });
      }
    }
    if (lastHover !== el) {
      fire(el, "pointerover", x, y, { relatedTarget: lastHover });
      fire(el, "mouseover", x, y, { relatedTarget: lastHover });
      const chain = [];
      for (let n = el; n && !(lastHover && n.contains(lastHover)); n = n.parentElement) chain.unshift(n);
      for (const n of chain) {
        fire(n, "pointerenter", x, y, { relatedTarget: lastHover });
        fire(n, "mouseenter", x, y, { relatedTarget: lastHover });
      }
    }
    fire(el, "pointermove", x, y, mods);
    fire(el, "mousemove", x, y, mods);
    lastHover = el;
  }

  function focusFor(el) {
    let n = el;
    while (n) {
      if (n.matches?.("input,select,textarea,button,a[href],summary,[tabindex],iframe") && !n.disabled) return n;
      if (n.isContentEditable) {
        while (n.parentElement?.isContentEditable) n = n.parentElement;
        return n;
      }
      if (tagOf(n) === "label" && n.control) return null;
      n = n.parentElement || n.getRootNode().host;
    }
    return null;
  }

  function deepActive() {
    let el = document.activeElement;
    while (el && shadowOf(el)?.activeElement) el = shadowOf(el).activeElement;
    return el;
  }

  // focus() in an unfocused window moves activeElement but fires no events.
  function setFocus(el) {
    const prev = deepActive();
    if (prev === el) return;
    const quiet = !document.hasFocus();
    if (el) el.focus({ preventScroll: true });
    else if (prev && prev !== document.body) prev.blur();
    if (!quiet) return;
    if (prev && prev !== document.body) {
      prev.dispatchEvent(new FocusEvent("blur", { composed: true }));
      prev.dispatchEvent(new FocusEvent("focusout", { bubbles: true, composed: true }));
    }
    if (el) {
      el.dispatchEvent(new FocusEvent("focus", { composed: true }));
      el.dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true }));
    }
  }

  function placeCaret(el, x, y) {
    const editable = el.closest?.("[contenteditable]") || (el.isContentEditable && el);
    if (!editable) return;
    const pos = document.caretPositionFromPoint(x, y);
    if (pos && editable.contains(pos.offsetNode)) getSelection().collapse(pos.offsetNode, pos.offset);
  }

  async function click(p) {
    const { el, x, y } = resolve(p);
    if (el.type === "file" || (tagOf(el) === "label" && el.control?.type === "file")) {
      throw new Error("That is a file input. Clicking it would open a file picker nobody can use from here; use file_upload with its ref instead.");
    }
    if (tagOf(el) === "option") {
      el.parentElement.closest("select").value = el.value;
    }
    const button = p.button === "right" ? 2 : 0;
    const buttons = button === 2 ? 2 : 1;
    const mods = modifierFlags(p.modifiers);
    const count = p.count || 1;
    let openUrl = null;

    // Firefox's popup blocker drops new tabs opened by scripted clicks, so spot
    // those links after the page has had its say and let background.js open them.
    const catcher = (e) => {
      const a = e.composedPath().find((n) => n.localName === "a" && n.href);
      if (!a || e.defaultPrevented || !/^(https?|file):/.test(a.href)) return;
      const newTab = mods.ctrlKey || mods.metaKey || (a.target && !["_self", "_top", "_parent"].includes(a.target.toLowerCase()));
      if (!newTab) return;
      e.preventDefault();
      openUrl = a.href;
    };

    moveTo(el, x, y, mods);
    for (let i = 1; i <= count; i++) {
      const ev = { button, buttons, detail: i, ...mods };
      fire(el, "pointerdown", x, y, ev);
      const proceed = fire(el, "mousedown", x, y, ev);
      if (proceed) {
        setFocus(focusFor(el));
        placeCaret(el, x, y);
      }
      await sleep(15);
      fire(el, "pointerup", x, y, { ...ev, buttons: 0 });
      fire(el, "mouseup", x, y, { ...ev, buttons: 0 });
      const target = el.isConnected ? el : deepElementFromPoint(x, y) || document.body;
      if (button === 2) {
        fire(target, "contextmenu", x, y, ev);
      } else {
        window.addEventListener("click", catcher);
        fire(target, "click", x, y, { ...ev, buttons: 0 });
        window.removeEventListener("click", catcher);
        if (i === 2) fire(target, "dblclick", x, y, { ...ev, buttons: 0 });
      }
    }
    if (count >= 2) {
      const field = deepActive();
      if (field && typeof field.select === "function" && count === 3) field.select();
      else if (field && typeof field.select === "function") selectWord(field);
      else {
        const pos = document.caretPositionFromPoint(x, y);
        if (pos) {
          const sel = getSelection();
          sel.collapse(pos.offsetNode, pos.offset);
          const unit = count === 3 ? "paragraphboundary" : "word";
          sel.modify("move", "backward", count === 3 ? "lineboundary" : unit);
          sel.modify("extend", "forward", count === 3 ? "lineboundary" : unit);
        }
      }
    }
    return { on: describe(focusableOrSelf(el)), openUrl };
  }

  const focusableOrSelf = (el) => el.closest?.("a,button,label,input,select,textarea,summary,[role]") || el;

  function selectWord(field) {
    try {
      const at = field.selectionStart ?? 0;
      const v = field.value;
      const start = v.slice(0, at).search(/\S+$/);
      const end = v.slice(at).search(/\s|$/);
      field.setSelectionRange(start < 0 ? at : start, at + end);
    } catch {}
  }

  function hover(p) {
    const { el, x, y } = resolve(p);
    moveTo(el, x, y, {});
    return { on: describe(focusableOrSelf(el)) };
  }

  async function drag({ x, y, toX, toY }) {
    const { el } = resolve({ x, y });
    const source = el.closest?.("[draggable=true]");
    moveTo(el, x, y, {});
    const held = { button: 0, buttons: 1, detail: 1 };
    fire(el, "pointerdown", x, y, held);
    fire(el, "mousedown", x, y, held);
    const dt = source ? new DataTransfer() : null;
    const dragFire = (target, type, cx, cy) =>
      target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, view: window, clientX: cx, clientY: cy, dataTransfer: dt }));
    if (source) dragFire(source, "dragstart", x, y);
    let over = null;
    for (let i = 1; i <= 12; i++) {
      const cx = x + ((toX - x) * i) / 12;
      const cy = y + ((toY - y) * i) / 12;
      const target = deepElementFromPoint(cx, cy) || document.body;
      if (source) {
        if (over !== target) {
          dragFire(target, "dragenter", cx, cy);
          if (over) dragFire(over, "dragleave", cx, cy);
          over = target;
        }
        dragFire(target, "dragover", cx, cy);
      } else {
        fire(target, "pointermove", cx, cy, { buttons: 1 });
        fire(target, "mousemove", cx, cy, { buttons: 1 });
      }
      await sleep(16);
    }
    const end = deepElementFromPoint(toX, toY) || document.body;
    if (source) {
      dragFire(end, "drop", toX, toY);
      dragFire(source, "dragend", toX, toY);
    } else {
      if (el.type === "range") {
        const r = el.getBoundingClientRect();
        const min = Number(el.min || 0), max = Number(el.max || 100);
        setValue(el, String(min + Math.min(1, Math.max(0, (toX - r.left) / r.width)) * (max - min)));
      }
      fire(end, "pointerup", toX, toY, { button: 0 });
      fire(end, "mouseup", toX, toY, { button: 0 });
    }
    lastHover = end;
    return { ok: true };
  }

  function scroll({ x, y, direction, amount = 3 }) {
    const dist = amount * 100;
    const dx = direction === "left" ? -dist : direction === "right" ? dist : 0;
    const dy = direction === "up" ? -dist : direction === "down" ? dist : 0;
    const start = deepElementFromPoint(x, y) || document.body;
    const free = start.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, deltaX: dx, deltaY: dy }));
    if (!free) return { scrolled: "the page handled the wheel itself" };
    const page = document.scrollingElement || document.documentElement;
    for (let n = start; n; n = n.parentElement || n.getRootNode().host) {
      const cs = getComputedStyle(n);
      const can = n === page || (dy ? /auto|scroll/.test(cs.overflowY) && n.scrollHeight > n.clientHeight : /auto|scroll/.test(cs.overflowX) && n.scrollWidth > n.clientWidth);
      if (!can) continue;
      const before = [n.scrollLeft, n.scrollTop];
      n.scrollBy({ left: dx, top: dy, behavior: "instant" });
      if (n.scrollLeft !== before[0] || n.scrollTop !== before[1]) {
        return { scrolled: n === page ? "page" : describe(n), position: `${Math.round(n.scrollTop)} of ${n.scrollHeight - n.clientHeight}px` };
      }
    }
    return { scrolled: "nothing (already at the end)" };
  }

  // ---------- keyboard ----------

  const isTextField = (el) =>
    !!el && (tagOf(el) === "textarea" || (tagOf(el) === "input" && !["checkbox", "radio", "button", "submit", "reset", "file", "image", "range", "color"].includes(el.type)));

  function setValue(el, value) {
    const proto = { input: HTMLInputElement, textarea: HTMLTextAreaElement, select: HTMLSelectElement }[tagOf(el)].prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value); // the native setter, so React-style frameworks notice
    el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertReplacementText" }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  // Editing goes through execCommand so undo, rich editors and frameworks all
  // see an ordinary edit.
  function edit(command, value) {
    const el = deepActive();
    if (el && (el.readOnly || el.disabled)) return false;
    const before = isTextField(el) ? el.value : null;
    if (document.execCommand(command, false, value)) return true;
    if (before === null || el.value !== before) return false;
    if (command === "insertText") {
      let v = before + value;
      try {
        if (el.selectionStart !== null) v = before.slice(0, el.selectionStart) + value + before.slice(el.selectionEnd);
      } catch {}
      setValue(el, v);
      return true;
    }
    return false;
  }

  const KEYS = {
    enter: "Enter", return: "Enter", tab: "Tab", escape: "Escape", esc: "Escape", backspace: "Backspace", delete: "Delete", del: "Delete",
    space: " ", up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight", arrowup: "ArrowUp", arrowdown: "ArrowDown",
    arrowleft: "ArrowLeft", arrowright: "ArrowRight", home: "Home", end: "End", pageup: "PageUp", page_up: "PageUp", pagedown: "PageDown",
    page_down: "PageDown", insert: "Insert",
  };
  const CODES = {
    Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, " ": 32, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39,
    Home: 36, End: 35, PageUp: 33, PageDown: 34, Insert: 45,
  };

  function keyInit(key, mods) {
    let code = key;
    let keyCode = CODES[key];
    if (key === " ") code = "Space";
    else if (/^[a-z]$/i.test(key)) { code = "Key" + key.toUpperCase(); keyCode = key.toUpperCase().charCodeAt(0); }
    else if (/^[0-9]$/.test(key)) { code = "Digit" + key; keyCode = key.charCodeAt(0); }
    else if (/^F\d+$/.test(key)) keyCode = 111 + Number(key.slice(1));
    return { key, code, keyCode: keyCode || 0, which: keyCode || 0, bubbles: true, cancelable: true, composed: true, view: window, ...mods };
  }

  function pressKey(key, mods, insert) {
    const target = deepActive() || document.body;
    const init = keyInit(key, mods);
    let ok = target.dispatchEvent(new KeyboardEvent("keydown", init));
    const plain = !mods.ctrlKey && !mods.metaKey && !mods.altKey;
    if (ok && plain && (key.length === 1 || key === "Enter")) {
      const charCode = key === "Enter" ? 13 : key.charCodeAt(0);
      ok = target.dispatchEvent(new KeyboardEvent("keypress", { ...init, charCode, keyCode: charCode, which: charCode }));
    }
    if (ok) defaultAction(target, key, mods, plain, insert);
    (deepActive() || document.body).dispatchEvent(new KeyboardEvent("keyup", init));
  }

  // Scripted key events don't trigger the browser's own behaviour, so do it here.
  function defaultAction(el, key, mods, plain) {
    const text = isTextField(el);
    const editable = text || el.isContentEditable;
    if ((mods.ctrlKey || mods.metaKey) && !mods.altKey) {
      const k = key.toLowerCase();
      if (k === "a") return text ? el.select() : void document.execCommand("selectAll");
      if (k === "z") return void document.execCommand(mods.shiftKey ? "redo" : "undo");
      if (k === "y") return void document.execCommand("redo");
      if (k === "backspace" && editable) return void edit("deleteWordBackward") ;
      if (el.isContentEditable && ["b", "i", "u"].includes(k)) return void document.execCommand({ b: "bold", i: "italic", u: "underline" }[k]);
      if (key === "Home") return scrollTo(0, 0);
      if (key === "End") return scrollTo(0, document.documentElement.scrollHeight);
      return;
    }
    if (!plain) return;
    if (key.length === 1 && editable) return void edit("insertText", key);
    switch (key) {
      case "Enter":
        if (tagOf(el) === "textarea") return void edit("insertText", "\n");
        if (el.isContentEditable) return void document.execCommand(mods.shiftKey ? "insertLineBreak" : "insertParagraph");
        if (["a", "button", "summary"].includes(tagOf(el)) || ["submit", "button", "reset"].includes(el.type)) return el.click();
        if (tagOf(el) === "input" && el.form) {
          el.dispatchEvent(new Event("change", { bubbles: true }));
          const submit = Array.from(el.form.elements).find((e) => e.type === "submit" || e.type === "image");
          if (submit) return submit.disabled ? undefined : submit.click();
          const fields = Array.from(el.form.elements).filter(isTextField);
          if (fields.length <= 1) el.form.requestSubmit();
        }
        return;
      case " ":
        if (["button", "summary"].includes(tagOf(el)) || ["checkbox", "radio", "submit", "button", "reset"].includes(el.type)) return el.click();
        return scrollBy({ top: innerHeight * 0.85 * (mods.shiftKey ? -1 : 1), behavior: "instant" });
      case "Tab": {
        const all = allElements().filter((n) => n.tabIndex >= 0 && !n.disabled && isVisible(n) && n.matches("a[href],button,input,select,textarea,summary,[tabindex],[contenteditable]"));
        if (isTextField(el)) el.dispatchEvent(new Event("change", { bubbles: true }));
        const i = all.indexOf(el);
        const next = all[(i + (mods.shiftKey ? -1 : 1) + all.length) % all.length];
        if (next) {
          setFocus(next);
          next.scrollIntoView({ block: "nearest", behavior: "instant" });
          if (tagOf(next) === "input" && isTextField(next)) next.select();
        }
        return;
      }
      case "Backspace": return void (editable && edit("delete"));
      case "Delete": return void (editable && edit("forwardDelete"));
      case "Escape": {
        const dialog = document.querySelector("dialog:modal");
        if (dialog && dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
        return;
      }
      case "PageDown": return scrollBy({ top: innerHeight * 0.85, behavior: "instant" });
      case "PageUp": return scrollBy({ top: -innerHeight * 0.85, behavior: "instant" });
    }
    if (/^(Arrow|Home$|End$)/.test(key)) return arrow(el, key, mods.shiftKey);
  }

  function arrow(el, key, extend) {
    const back = key === "ArrowLeft" || key === "ArrowUp" || key === "Home";
    const vertical = key === "ArrowUp" || key === "ArrowDown";
    if (tagOf(el) === "select") {
      const i = el.selectedIndex + (key === "Home" ? -Infinity : key === "End" ? Infinity : back ? -1 : 1);
      const to = Math.max(0, Math.min(el.options.length - 1, i));
      if (to !== el.selectedIndex) setValue(el, el.options[to].value);
      return;
    }
    if (el.type === "radio" && el.name) {
      const group = Array.from(el.getRootNode().querySelectorAll(`input[type=radio][name="${CSS.escape(el.name)}"]`)).filter((r) => r.form === el.form && !r.disabled);
      const next = group[(group.indexOf(el) + (back ? -1 : 1) + group.length) % group.length];
      setFocus(next);
      return next.click();
    }
    if (el.type === "range" || el.type === "number") {
      if (el.type === "number" && !vertical) return;
      const v = el.valueAsNumber || 0;
      el[back === vertical ? "stepUp" : "stepDown"]();
      if (el.valueAsNumber !== v) setValue(el, el.value);
      return;
    }
    if (isTextField(el)) {
      try {
        const len = el.value.length;
        const head = el.selectionDirection === "backward" ? el.selectionStart : el.selectionEnd;
        const anchor = el.selectionDirection === "backward" ? el.selectionEnd : el.selectionStart;
        let to = key === "Home" ? 0 : key === "End" ? len : head + (back ? -1 : 1);
        if (tagOf(el) === "textarea" && (vertical || key === "Home" || key === "End")) {
          const lineStart = el.value.lastIndexOf("\n", head - 1) + 1;
          const lineEnd = (el.value + "\n").indexOf("\n", head);
          if (key === "Home") to = lineStart;
          else if (key === "End") to = lineEnd;
          else if (key === "ArrowUp") {
            const prev = el.value.lastIndexOf("\n", lineStart - 2) + 1;
            to = lineStart === 0 ? 0 : Math.min(prev + head - lineStart, lineStart - 1);
          } else {
            const nextEnd = (el.value + "\n").indexOf("\n", lineEnd + 1);
            to = lineEnd >= len ? len : Math.min(lineEnd + 1 + head - lineStart, nextEnd);
          }
        } else if (vertical) to = back ? 0 : len;
        to = Math.max(0, Math.min(len, to));
        if (extend) el.setSelectionRange(Math.min(anchor, to), Math.max(anchor, to), to < anchor ? "backward" : "forward");
        else el.setSelectionRange(to, to);
      } catch {}
      return;
    }
    if (el.isContentEditable) {
      const unit = vertical ? "line" : key === "Home" || key === "End" ? "lineboundary" : "character";
      return getSelection().modify(extend ? "extend" : "move", back ? "backward" : "forward", unit);
    }
    if (key === "Home") return scrollTo(0, 0);
    if (key === "End") return scrollTo(0, document.documentElement.scrollHeight);
    scrollBy({ top: vertical ? (back ? -60 : 60) : 0, left: vertical ? 0 : back ? -60 : 60, behavior: "instant" });
  }

  async function key({ text, repeat = 1 }) {
    const combos = text.trim() === "" ? [" "] : text.trim().split(/\s+/);
    for (let i = 0; i < repeat; i++) {
      for (const combo of combos) {
        const parts = combo === "+" ? ["+"] : combo.split("+").map((s) => s || "+");
        const last = parts.pop();
        const names = parts.map((m) => ({ control: "ctrl", cmd: "meta", command: "meta", win: "meta", windows: "meta", option: "alt" }[m.toLowerCase()] || m.toLowerCase()));
        const k = KEYS[last.toLowerCase()] || (/^f\d{1,2}$/i.test(last) ? last.toUpperCase() : last);
        if (k.length > 1 && !CODES[k] && !/^F\d/.test(k)) throw new Error(`Unknown key "${last}"`);
        pressKey(names.includes("shift") && k.length === 1 ? k.toUpperCase() : k, modifierFlags(names));
        await sleep(10);
      }
    }
    return { focus: focusSummary() };
  }

  function focusSummary() {
    const el = deepActive();
    return el && el !== document.body ? describe(el) : "nothing focused";
  }

  async function type({ text }) {
    const el = deepActive();
    if (!el || (!isTextField(el) && !el.isContentEditable)) {
      if (document.designMode !== "on") {
        // Some apps (Google Docs, games) listen for keys with no text field focused.
        for (const ch of text) { pressKey(ch === "\n" ? "Enter" : ch, {}); await sleep(5); }
        return { focus: focusSummary(), warning: "No text field was focused; the keys were sent to the page. Click a field first if nothing changed." };
      }
    }
    if (el.readOnly || el.disabled) throw new Error("The focused field is read-only or disabled.");
    if (tagOf(el) === "input" && ["date", "time", "month", "week", "datetime-local"].includes(el.type)) {
      setValue(el, text);
      if (!el.value) throw new Error(`"${text}" isn't valid for a ${el.type} field. Use ${{ date: "YYYY-MM-DD", time: "HH:MM", month: "YYYY-MM", week: "YYYY-Www" }[el.type] || "YYYY-MM-DDTHH:MM"}.`);
      return { focus: focusSummary() };
    }
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (i) pressKey("Enter", {});
      if (lines[i].length > 300) edit("insertText", lines[i]);
      else for (const ch of lines[i]) {
        pressKey(ch, {});
        if (lines[i].length < 60) await sleep(5);
      }
    }
    const now = deepActive();
    if (isTextField(now)) now.dispatchEvent(new Event("change", { bubbles: true }));
    return { focus: focusSummary() };
  }

  // ---------- forms and files ----------

  function formInput({ ref, value }) {
    const el = byRef(ref);
    const tag = tagOf(el);
    el.scrollIntoView({ block: "center", behavior: "instant" });
    if (el.disabled) throw new Error("That field is disabled.");
    if (el.type === "checkbox" || el.type === "radio" || ["checkbox", "switch"].includes(el.getAttribute("role"))) {
      const on = value === true || /^(true|on|yes|1|checked)$/i.test(String(value));
      const now = "checked" in el ? el.checked : el.getAttribute("aria-checked") === "true";
      if (now !== on) el.click();
    } else if (tag === "select") {
      const wants = (el.multiple ? String(value).split(",") : [String(value)]).map((v) => v.trim().toLowerCase());
      const match = (w) => Array.from(el.options).find((o) => o.value.toLowerCase() === w || o.text.trim().toLowerCase() === w) ||
        Array.from(el.options).find((o) => w && o.text.toLowerCase().includes(w));
      const found = wants.map(match);
      if (found.includes(undefined)) throw new Error("No option matches. Options: " + Array.from(el.options).map((o) => o.text.trim()).join(" | "));
      if (el.multiple) {
        for (const o of el.options) o.selected = found.includes(o);
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      } else {
        el.selectedIndex = found[0].index;
        el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }
    } else if (el.type === "file") {
      throw new Error("Use file_upload for file inputs.");
    } else if (tag === "input" || tag === "textarea") {
      setFocus(el);
      setValue(el, String(value));
      if (String(value) && !el.value) throw new Error(`The ${el.type} field rejected "${value}".`);
    } else if (el.isContentEditable) {
      setFocus(el);
      getSelection().selectAllChildren(el);
      document.execCommand("insertText", false, String(value));
    } else throw new Error(`${describe(el)} is not a form field.`);
    return { now: describe(el) };
  }

  function putFiles({ ref, x, y, files }) {
    // Built inside the page: Firefox hides dropped files the page itself didn't add.
    const page = window.wrappedJSObject;
    const pageDt = new page.DataTransfer();
    for (const f of files) {
      const bytes = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
      pageDt.items.add(new page.File(cloneInto([bytes], page), f.name, cloneInto({ type: f.type }, page)));
    }
    const dt = XPCNativeWrapper(pageDt);
    let el = ref ? byRef(ref) : resolve({ x, y }).el;
    if (ref && el.type !== "file") el = el.querySelector("input[type=file]") || (el.control?.type === "file" ? el.control : el);
    if (el.type === "file") {
      if (files.length > 1 && !el.multiple) throw new Error("That file input takes only one file.");
      el.files = dt.files;
      el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return { how: "file input", names: files.map((f) => f.name) };
    }
    const r = el.getBoundingClientRect();
    const at = { clientX: x ?? r.left + r.width / 2, clientY: y ?? r.top + r.height / 2 };
    let accepted = false;
    for (const t of ["dragenter", "dragover", "drop"]) {
      const e = new DragEvent(t, { bubbles: true, cancelable: true, composed: true, view: window, dataTransfer: dt, ...at });
      if (!el.dispatchEvent(e)) accepted = true;
    }
    if (!accepted) throw new Error("That element is not a file input and did not accept a drop.");
    return { how: "drag and drop", names: files.map((f) => f.name) };
  }

  // ---------- running code as the page ----------

  // Finds a way to run `text` so its last expression is the result, with await allowed.
  function wrapCode(text) {
    const parses = (body) => {
      try { new Function(`return (async () => {${body}\n})`); return true; } catch { return false; }
    };
    if (parses(`return (${text}\n)`)) return `return (${text}\n)`;
    const cuts = [];
    for (let i = text.length - 1; i > 0; i--) if (text[i] === ";" || text[i] === "\n" || text[i] === "}") cuts.push(i + 1);
    for (const c of cuts.slice(0, 400)) {
      const tail = text.slice(c).replace(/;?\s*$/, "");
      if (!tail.trim() || /^\s*(\/\/|\/\*)/.test(tail)) continue;
      const body = `${text.slice(0, c)}\nreturn (${tail}\n)`;
      if (parses(body)) return body;
    }
    return text;
  }

  const SERIALIZE = `(v) => { if (v === undefined) return "undefined"; if (typeof v === "string") return v;
    if (typeof v === "function" || typeof v === "symbol" || typeof v === "bigint") return String(v);
    if (v instanceof Element) return v.outerHTML.slice(0, 2000); if (v instanceof Error) return String(v.stack || v);
    const seen = new WeakSet(); try { return JSON.stringify(v, (k, x) => { if (typeof x === "bigint") return String(x);
    if (x instanceof Node) return "<" + x.nodeName.toLowerCase() + ">"; if (x instanceof Map) return [...x]; if (x instanceof Set) return [...x];
    if (x && typeof x === "object") { if (seen.has(x)) return "[circular]"; seen.add(x); } return x; }, 2); } catch { return String(v); } }`;

  async function js({ text }) {
    const code = `(async () => { const __s = ${SERIALIZE}; try { return "+" + __s(await (async () => {${wrapCode(text)}\n})()); } catch (e) { return "-" + (e && e.name ? e.name + ": " + e.message : String(e)); } })()`;
    let promise;
    let note = "";
    try {
      promise = window.eval(code); // runs as the page, with its variables
    } catch (e) {
      if (/SyntaxError/.test(String(e))) throw new Error(String(e));
      // The site's security policy forbids eval: use our own sandbox instead.
      note = "This site blocks injected code, so it ran in the extension's sandbox: the DOM is available, page variables are under window.wrappedJSObject.";
      promise = (0, eval)(code);
    }
    const out = await new Promise((res, rej) => {
      const p = note ? promise : promise.wrappedJSObject || promise;
      if (note) return p.then(res, rej);
      p.then(exportFunction((v) => res(String(v)), window), exportFunction((e) => rej(new Error(String(e))), window));
    });
    if (out[0] === "-") throw new Error(out.slice(1));
    return { result: out.slice(1), note };
  }

  // ---------- hooks into the page: console, dialogs, window.open ----------

  let logs = [];
  let dialogs = [];
  let popups = [];
  let actingUntil = Date.now() + 8000;
  let acceptDialogs = false;

  function log(level, text) {
    logs.push({ level, time: Date.now(), text: String(text).slice(0, 4000) });
    if (logs.length > 1000) logs = logs.slice(-800);
  }

  function installHooks() {
    const page = window.wrappedJSObject;
    if (!page || typeof exportFunction !== "function") return;
    const show = (v) => {
      try {
        if (v === null || typeof v !== "object") return String(v);
        const raw = v.wrappedJSObject || v;
        if (Object.prototype.toString.call(v) === "[object Error]") return `${raw.name}: ${raw.message}\n${raw.stack || ""}`.trim();
        return page.JSON.stringify(raw) ?? String(v);
      } catch {
        return "[object]";
      }
    };
    for (const level of ["log", "info", "warn", "error", "debug", "trace"]) {
      const original = page.console[level];
      exportFunction(function (...args) {
        try { log(level, args.map(show).join(" ")); } catch {}
        return original.call(page.console, ...args);
      }, page.console, { defineAs: level });
    }
    window.addEventListener("error", (e) => {
      if (e.message) log("exception", `${e.message} (${e.filename}:${e.lineno}:${e.colno})`);
    });
    window.addEventListener("unhandledrejection", (e) => {
      let why = "";
      try { why = show(e.reason); } catch {}
      log("exception", `Unhandled promise rejection: ${why}`);
    });

    // An open dialog freezes the page and every tool with it. While Claude is
    // acting, answer it and report it; otherwise leave it to the user.
    const originals = { alert: page.alert, confirm: page.confirm, prompt: page.prompt };
    for (const kind of Object.keys(originals)) {
      exportFunction(function (message, initial) {
        if (Date.now() > actingUntil) return originals[kind].call(page, ...arguments);
        const yes = kind === "alert" || acceptDialogs;
        dialogs.push({ kind, message: String(message ?? "").slice(0, 1000), answer: yes ? "accepted" : "dismissed" });
        if (kind === "confirm") return yes;
        if (kind === "prompt") return yes ? String(initial ?? "") : null;
      }, page, { defineAs: kind });
    }

    const open = page.open;
    exportFunction(function (url, ...rest) {
      const w = open.call(page, url, ...rest);
      if (!w && url && Date.now() < actingUntil) {
        try {
          const full = new URL(String(url), document.baseURI).href;
          if (/^https?:/.test(full)) popups.push(full);
        } catch {}
      }
      return w;
    }, page, { defineAs: "open" });
  }

  // ---------- the "Claude is using this tab" frame ----------

  let overlayHost = null;
  let overlayParts = null;
  let fadeTimer = null;

  function overlay({ state }) {
    if (!isTop || !document.documentElement) return;
    if (!overlayHost || !overlayHost.isConnected) {
      overlayHost = document.createElement("mcp-bridge-overlay");
      overlayHost.style.cssText = "all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important;";
      const root = overlayHost.attachShadow({ mode: "closed" });
      const glow = document.createElement("div");
      const bar = document.createElement("div");
      const label = document.createElement("span");
      const button = document.createElement("button");
      glow.style.cssText = "position:absolute;inset:0;transition:opacity .3s;";
      bar.style.cssText = "position:absolute;bottom:16px;left:50%;transform:translateX(-50%);display:flex;gap:12px;align-items:center;padding:7px 8px 7px 16px;border-radius:999px;background:#1f2430;color:#fff;font:13px/1.4 system-ui,sans-serif;box-shadow:0 4px 18px rgba(0,0,0,.35);transition:opacity .3s;pointer-events:auto;";
      button.style.cssText = "border:0;border-radius:999px;padding:5px 14px;font:600 13px system-ui,sans-serif;color:#1f2430;background:#fff;cursor:pointer;";
      // isTrusted: only a real click counts, so neither the page nor Claude can press this.
      button.addEventListener("click", (e) => e.isTrusted && browser.runtime.sendMessage({ type: "toggle-pause" }));
      bar.append(label, button);
      root.append(glow, bar);
      overlayParts = { glow, bar, label, button };
      document.documentElement.append(overlayHost);
    }
    const { glow, bar, label, button } = overlayParts;
    clearTimeout(fadeTimer);
    overlayHost.style.setProperty("display", state === "hidden" ? "none" : "block", "important");
    if (state === "hidden") return;
    const paused = state === "paused";
    glow.style.boxShadow = paused ? "none" : "inset 0 0 0 2px rgba(64,132,255,.85), inset 0 0 26px rgba(64,132,255,.45)";
    label.textContent = paused ? "Claude is stopped" : "Claude is using this tab";
    button.textContent = paused ? "Resume" : "Stop";
    glow.style.opacity = bar.style.opacity = "1";
    bar.style.pointerEvents = "auto";
    if (!paused) {
      fadeTimer = setTimeout(() => {
        glow.style.opacity = bar.style.opacity = "0";
        bar.style.pointerEvents = "none";
      }, 6000);
    }
  }

  // ---------- entry point ----------

  const commands = {
    readPage, pageText, find, descend, click, hover, drag, scroll, key, type, formInput, putFiles, js, overlay,
    scrollTo: ({ ref }) => {
      const el = byRef(ref);
      el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      return { on: describe(el) };
    },
    metrics: () => ({ width: innerWidth, height: innerHeight, scrollX, scrollY, ratio: devicePixelRatio }),
    readLogs: ({ clear }) => {
      const out = logs;
      if (clear) logs = [];
      return out;
    },
    // What happened on the page as a side effect of the last action.
    aftermath: () => {
      const out = { dialogs, popups };
      dialogs = [];
      popups = [];
      return out;
    },
  };
  const ACTIONS = new Set(["click", "hover", "drag", "scroll", "key", "type", "formInput", "putFiles", "js"]);

  globalThis.__mcp = {
    async run(name, params = {}) {
      try {
        if (ACTIONS.has(name)) {
          actingUntil = Date.now() + 8000;
          acceptDialogs = params.dialog === "accept";
        }
        return { ok: await commands[name](params) };
      } catch (e) {
        return { error: String(e?.message || e) };
      }
    },
  };

  try {
    installHooks();
  } catch (e) {
    console.warn("MCP Browser Bridge could not hook this page:", e);
  }
})();
true;
