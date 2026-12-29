"use strict";
const byId = id => document.getElementById(id);
const element = (tag, parent, text) => {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  parent.append(el);
  return el;
};
const load = async path => {
  const response = await fetch(path);
  if (!response.ok) throw new Error();
  return response.json();
};

async function start() {
  const [{ key, generation, agents, finished: result }, themes] = await Promise.all([load("config"), load("themes.json")]);
  const title = key === "manual" ? "Manual" : "Issue #" + key;
  byId("title").textContent = title;
  const views = new Map();
  const connection = path => new WebSocket("ws://" + location.host + location.pathname + path);
  const notify = byId("notify");
  const copy = byId("copy");
  const cache = "coord/" + generation;
  let episodes = new Set();
  let seeded = false;
  let enabled = false;
  let selected;
  let connected = false;
  let feedId;
  let revoked = false;
  let duplicate = false;
  let moved = false;
  let finished = result;
  const dropped = new Set();
  const REVOKED = 4001;
  const DROPPED = 4002;
  const DUPLICATE = 4003;
  let snapshot;
  try {
    const saved = JSON.parse(sessionStorage.getItem(cache));
    if (saved) {
      seeded = saved.seeded;
      episodes = new Set(saved.episodes);
      enabled = saved.enabled;
    }
  } catch { /* storage optional */ }
  const save = () => {
    try { sessionStorage.setItem(cache, JSON.stringify({ seeded, enabled, episodes: [...episodes] })); } catch { /* private mode */ }
  };
  const alertButton = () => {
    notify.disabled = !window.Notification || Notification.permission === "denied";
    enabled = enabled && !notify.disabled && Notification.permission === "granted";
    notify.textContent = notify.disabled ? "Alerts unavailable" : enabled ? "Disable alerts" : "Enable alerts";
    notify.setAttribute("aria-pressed", String(enabled));
    save();
  };
  alertButton();
  notify.onclick = async () => {
    try { enabled = !enabled && await Notification.requestPermission() === "granted"; }
    catch { enabled = false; }
    alertButton();
  };
  let gesture, lastPress, feedbackTimer;
  let attempt = 0;
  const live = view => view === selected && view.verified && connected && !document.hidden &&
    !finished && !revoked && !dropped.has(view.id);
  function cancelGesture(view) {
    if (!view || gesture?.view === view) gesture = undefined;
    if (!view || lastPress?.view === view) lastPress = undefined;
  }
  window.addEventListener("blur", () => cancelGesture());
  document.addEventListener("visibilitychange", () => { if (document.hidden) cancelGesture(); });

  // Observe the reports xterm actually forwards, including releases outside the panel.
  function mouseReport(view, text) {
    if (!live(view)) return;
    const report = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/.exec(text);
    if (!report) return;
    const [, button, x, y, action] = report;
    const now = performance.now();
    if (button === "0" && action === "M") {
      const double = lastPress?.view === view && lastPress.x === x && lastPress.y === y && now - lastPress.time < 500;
      lastPress = { view, x, y, time: now };
      gesture = { view, double, motions: 0 };
    } else if (gesture?.view === view && !gesture.until) {
      if (button === "32" && action === "M") gesture.motions++;
      if (button === "0" && action === "m") {
        // Each motion queues a separate ownership check before tmux sees the release.
        if (gesture.motions || gesture.double) gesture.until = now + Math.min(15000, 2000 + 50 * gesture.motions);
        else gesture = undefined;
      }
    }
  }
  function resetFeedback() {
    attempt++;
    clearTimeout(feedbackTimer);
    copy.textContent = "Copy selection";
  }
  function updateCopy() {
    copy.disabled = finished || revoked || !selected || dropped.has(selected.id) ||
      !(selected.term.hasSelection() || selected.copied);
  }
  async function writeCopy(text, manual) {
    if (!text) return;
    resetFeedback();
    const current = attempt;
    let label = "Copied";
    try { await navigator.clipboard.writeText(text); }
    catch { label = manual ? "Use system copy" : "Copy blocked: click here or press ⌘C"; }
    if (current !== attempt) return;
    copy.textContent = label;
    feedbackTimer = setTimeout(() => {
      if (current === attempt) resetFeedback();
    }, label === "Copied" ? 2000 : 8000);
  }
  function handleCopy(view, data) {
    // Consume even queries without replying. tmux's own copies use an empty target.
    if (!live(view) || gesture?.view !== view || !gesture.until || performance.now() > gesture.until ||
        data.length > 1048577 || data[0] !== ";") return true;
    const payload = data.slice(1);
    if (payload.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) return true;
    let text;
    try {
      const bytes = Uint8Array.from(atob(payload), char => char.charCodeAt(0));
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch { return true; }
    if (text) {
      gesture = undefined;
      view.copied = text;
      updateCopy();
      writeCopy(text, false);
    }
    return true;
  }
  function drop(id) {
    if (dropped.has(id)) return;
    dropped.add(id);
    const view = views.get(id);
    if (!view) return;
    cancelGesture(view);
    view.copied = "";
    if (view === selected) {
      resetFeedback();
      updateCopy();
    }
  }
  copy.onclick = () => {
    if (copy.disabled) return;
    writeCopy(selected.term.getSelection() || selected.copied, true);
    selected.term.focus();
  };
  function reveal(id) {
    cancelGesture();
    resetFeedback();
    selected = views.get(id);
    for (const view of views.values()) {
      const active = view === selected;
      view.tab.setAttribute("aria-selected", String(active));
      view.panel.setAttribute("aria-hidden", String(!active));
      view.panel.inert = !active;
    }
    selected.tab.scrollIntoView({ block: "nearest", inline: "nearest" });
    selected.fit();
    selected.term.focus();
    updateCopy();
  }
  function render() {
    if (finished || revoked) {
      cancelGesture();
      resetFeedback();
      for (const view of views.values()) view.copied = "";
      copy.disabled = true;
    }
    const list = byId("attention");
    if (finished && !revoked) {
      byId("count").textContent = finished.status || "Complete";
      document.title = title + " · " + byId("count").textContent;
      list.replaceChildren();
      byId("tabs").hidden = true;
      byId("panels").hidden = true;
      byId("result").hidden = false;
      byId("report").textContent = finished.report;
      const link = byId("pull");
      if (/^https:\/\/[^\s]+$/i.test(finished.url)) {
        link.href = finished.url;
        link.hidden = false;
      }
      notify.disabled = copy.disabled = true;
      return;
    }
    if (revoked) {
      byId("result").hidden = true;
      const command = key === "manual" ? "coord manual" : "coord attach " + key;
      byId("count").textContent = moved ? "This session moved to another page." : duplicate
        ? "This session is open in another tab. Close that tab and reload here to take over."
        : "Coord closed this page. To reopen, run " + command + ".";
      document.title = title + " · Closed";
      list.replaceChildren();
      notify.disabled = true;
      for (const view of views.values()) {
        view.chip.textContent = "closed";
        view.term.options.disableStdin = true;
      }
      return;
    }
    const urgent = new Map();
    const unknown = [];
    const question = snapshot?.question;
    if (question) urgent.set("question/" + question.id, { id: views.has("control") ? "control" : question.agent, label: "needs-decision" });
    for (const [id, view] of views) {
      if (id === "control") {
        const coord = snapshot?.coord;
        view.chip.textContent = !connected ? "reconnecting" : coord?.state || "checking";
        view.note.hidden = !coord || coord.state === "running";
        if (!view.note.hidden) {
          const code = coord.exitCode == null ? "" : " (exit " + coord.exitCode + ")";
          view.note.textContent = ["Coordinator " + coord.state + code,
            coord.resume && "Resume with " + coord.resume, coord.output].filter(Boolean).join("\n\n");
        }
        continue;
      }
      if (dropped.has(id)) {
        view.chip.textContent = "left issue";
        view.chip.className = "unknown";
        view.term.options.disableStdin = true;
        continue;
      }
      const sample = connected && snapshot?.samples.find(item => item.id === id);
      const state = sample?.status || "unknown";
      const reasons = sample?.reasons || [];
      for (const reason of reasons) {
        if (reason !== "needs-decision") urgent.set(id + "/" + reason, { id, label: reason });
      }
      if (state === "unknown") unknown.push(id);
      for (const reason of sample?.cleared || []) episodes.delete(id + "/" + reason);
      view.chip.textContent = state + (view.verified ? "" : " · reconnecting");
      view.chip.className = reasons.length ? "urgent" : state;
    }
    if (connected && snapshot?.available) {
      for (const episode of episodes) {
        if (episode.startsWith("question/") && !urgent.has(episode)) episodes.delete(episode);
      }
    }
    const n = urgent.size;
    const count = n + " need" + (n === 1 ? "s" : "") + " attention";
    byId("count").textContent = count;
    document.title = `${n ? "(" + n + ") " : unknown.length ? "(?) " : ""}${title} · Coord`;
    const color = n ? "#ffaf45" : unknown.length ? "#9caec2" : "#74dfb8";
    byId("icon").href = "data:image/svg+xml," + encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="16" fill="${color}"/><text x="16" y="23" text-anchor="middle" font-size="20">${n || (unknown.length ? "?" : "✓")}</text></svg>`);
    const signature = JSON.stringify([[...urgent], unknown]);
    const changed = list.dataset.signature !== signature;
    if (changed) { list.replaceChildren(); list.dataset.signature = signature; }
    for (const [episode, { id, label }] of urgent) {
      const text = (id === "control" ? "Coord" : id || title) + " · " + label;
      if (changed) {
        const entry = element(id ? "button" : "span", list, text);
        entry.className = "urgent";
        if (id) entry.onclick = () => reveal(id);
      }
      if (enabled && seeded && !episodes.has(episode)) {
        try { new Notification(title, { body: text, tag: cache + episode }); } catch { /* banner stays available */ }
      }
      episodes.add(episode);
    }
    if (changed && unknown.length) element("span", list, "Unknown · " + unknown.join(", ")).className = "unknown";
    if (connected && snapshot?.available) seeded = true;
    save();
  }

  for (const agent of agents) {
    const { id, fontSize, fontFamily } = agent;
    const theme = themes[agent.theme];
    const tab = element("button", byId("tabs"), id === "control" ? "Coord" : id);
    tab.setAttribute("role", "tab");
    const chip = element("span", tab, "unknown");
    const panel = element("article", byId("panels"));
    panel.id = "panel-" + id;
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-label", id);
    tab.setAttribute("aria-controls", panel.id);
    panel.style.background = theme.background;
    const term = new Terminal({ theme, fontSize, fontFamily, disableStdin: true, cursorBlink: true,
      macOptionClickForcesSelection: true, altClickMovesCursor: false });
    const addon = new FitAddon.FitAddon();
    term.loadAddon(addon);
    term.open(panel);
    const send = data => {
      if (!connected || revoked || dropped.has(id) || !view.verified || socket?.readyState !== WebSocket.OPEN) return;
      if (socket.bufferedAmount > 1048576) socket.close();
      else socket.send(data);
    };
    const size = () => {
      if (view === selected && panel.clientWidth && panel.clientHeight) send(JSON.stringify({ cols: term.cols, rows: term.rows }));
    };
    const view = { id, copied: "", tab, panel, term, chip, verified: false, fit() {
      if (view === selected && panel.clientWidth && panel.clientHeight) { addon.fit(); size(); }
    } };
    if (id === "control") { view.note = element("pre", panel); view.note.hidden = true; }
    views.set(id, view);
    let socket;
    tab.onclick = () => reveal(id);
    term.onData(text => {
      mouseReport(view, text);
      send(new TextEncoder().encode(text));
    });
    term.onBinary(text => send(Uint8Array.from(text, char => char.charCodeAt(0))));
    term.parser.registerOscHandler(52, data => handleCopy(view, data));
    term.attachCustomKeyEventHandler(event => {
      if (event.type !== "keydown" || !event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ||
          event.key.toLowerCase() !== "c" || view !== selected || term.hasSelection() || !view.copied) return true;
      event.preventDefault();
      writeCopy(view.copied, true);
      return false;
    });
    term.onSelectionChange(() => {
      if (term.hasSelection()) {
        cancelGesture(view);
        view.copied = "";
        if (view === selected) resetFeedback();
      }
      updateCopy();
    });
    new ResizeObserver(view.fit).observe(panel);
    const verify = ok => {
      if (!ok) cancelGesture(view);
      view.verified = ok;
      term.options.disableStdin = !ok;
      if (ok) view.fit();
      render();
    };
    view.connect = () => {
      if (finished || (id === "control" && snapshot?.coord?.state !== "running")) return;
      if (socket || !connected || revoked || dropped.has(id)) return;
      socket = connection(feedId + "/term/" + id);
      socket.binaryType = "arraybuffer";
      socket.onopen = () => term.reset();
      socket.onmessage = ({ data }) => {
        if (typeof data === "string") verify(JSON.parse(data).verified === true);
        else term.write(new Uint8Array(data));
      };
      socket.onclose = ({ code }) => {
        socket = undefined;
        if (code === DROPPED) drop(id);
        if (code === REVOKED) revoked = true;
        verify(false);
        if (!revoked && !dropped.has(id)) setTimeout(view.connect, 2000);
      };
    };
  }
  reveal(agents[0].id);
  render();
  function subscribe() {
    if (revoked) return;
    const feed = connection("status");
    feed.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      for (const id of message.dropped || []) drop(id);
      if (message.finished) finished = message.finished;
      if (message.ready) {
        feedId = message.feed;
        connected = true;
        for (const view of views.values()) view.connect();
      } else {
        snapshot = message;
        views.get("control")?.connect();
      }
      render();
    };
    feed.onclose = ({ code, reason }) => {
      cancelGesture();
      connected = false;
      snapshot = undefined;
      duplicate = code === DUPLICATE;
      moved = duplicate && !!reason;
      if (code === REVOKED || duplicate) revoked = true;
      for (const view of views.values()) {
        view.verified = false;
        view.term.options.disableStdin = true;
      }
      render();
      if (!revoked) setTimeout(subscribe, 2000);
    };
  }
  subscribe();
}

start().catch(() => { byId("title").textContent = "Viewer unavailable. Run coord attach again."; });
