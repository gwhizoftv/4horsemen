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
  const [{ key, generation, agents }, themes] = await Promise.all([load("config"), load("themes.json")]);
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
  const updateCopy = () => { copy.disabled = !navigator.clipboard || !selected?.term.hasSelection(); };
  copy.onclick = async () => {
    if (!selected) return;
    try { await navigator.clipboard.writeText(selected.term.getSelection()); }
    catch { copy.textContent = "Use system copy"; }
    selected.term.focus();
  };
  function reveal(id) {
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
    const list = byId("attention");
    const urgent = new Map();
    const unknown = [];
    const retain = new Set();
    const question = snapshot?.question;
    if (question) urgent.set("question/" + question.id, { id: question.agent, label: "needs-decision" });
    for (const [id, view] of views) {
      const sample = connected && snapshot?.samples.find(item => item.id === id);
      const state = sample?.status || "unknown";
      const reasons = sample?.reasons || [];
      for (const reason of reasons) {
        if (reason !== "needs-decision") urgent.set(id + "/" + reason, { id, label: reason });
      }
      if (state === "unknown") unknown.push(id);
      if (!sample || reasons.length || state === "unknown") retain.add(id);
      view.chip.textContent = state + (view.verified ? "" : " · reconnecting");
      view.chip.className = reasons.length ? "urgent" : state;
    }
    if (!connected || !snapshot?.available) retain.add("question");
    for (const episode of episodes) {
      if (!urgent.has(episode) && !retain.has(episode.split("/")[0])) episodes.delete(episode);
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
      const text = (id || title) + " · " + label;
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
    const tab = element("button", byId("tabs"), id);
    tab.setAttribute("role", "tab");
    const chip = element("span", tab, "unknown");
    const panel = element("article", byId("panels"));
    panel.id = "panel-" + id;
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-label", id);
    tab.setAttribute("aria-controls", panel.id);
    panel.style.background = theme.background;
    const term = new Terminal({ theme, fontSize, fontFamily, disableStdin: true, cursorBlink: true });
    const addon = new FitAddon.FitAddon();
    term.loadAddon(addon);
    term.open(panel);
    const send = data => {
      if (!view.verified || socket?.readyState !== WebSocket.OPEN) return;
      if (socket.bufferedAmount > 1048576) socket.close();
      else socket.send(data);
    };
    const size = () => {
      if (view === selected && panel.clientWidth && panel.clientHeight) send(JSON.stringify({ cols: term.cols, rows: term.rows }));
    };
    const view = { tab, panel, term, chip, verified: false, fit() {
      if (view === selected && panel.clientWidth && panel.clientHeight) { addon.fit(); size(); }
    } };
    views.set(id, view);
    let socket;
    tab.onclick = () => reveal(id);
    term.onData(text => send(new TextEncoder().encode(text)));
    term.onBinary(text => send(Uint8Array.from(text, char => char.charCodeAt(0))));
    term.onSelectionChange(updateCopy);
    new ResizeObserver(view.fit).observe(panel);
    const verify = ok => {
      view.verified = ok;
      term.options.disableStdin = !ok;
      if (ok) view.fit();
      render();
    };
    view.connect = () => {
      if (socket || !connected) return;
      socket = connection("term/" + id);
      socket.binaryType = "arraybuffer";
      socket.onopen = () => term.reset();
      socket.onmessage = ({ data }) => {
        if (typeof data === "string") verify(JSON.parse(data).verified === true);
        else term.write(new Uint8Array(data));
      };
      socket.onclose = () => {
        socket = undefined;
        verify(false);
        setTimeout(view.connect, 2000);
      };
    };
  }
  reveal(agents[0].id);
  render();
  function subscribe() {
    const feed = connection("status");
    feed.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.ready) {
        connected = true;
        for (const view of views.values()) view.connect();
      } else { snapshot = message; render(); }
    };
    feed.onclose = () => {
      connected = false;
      snapshot = undefined;
      render();
      setTimeout(subscribe, 2000);
    };
  }
  subscribe();
}

start().catch(() => { byId("title").textContent = "Viewer unavailable. Run coord attach again."; });
