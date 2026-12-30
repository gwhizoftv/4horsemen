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
  const COPY_LABEL = "Copy selection";
  const MAX_OSC52 = 1048576;
  const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let snapshot;
  let gesture;
  let lastPress;
  let copyAttempt = 0;
  let copyTimer;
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
  const cancelGesture = view => {
    if (!view || gesture?.view === view) gesture = undefined;
    if (!view || lastPress?.view === view) lastPress = undefined;
  };
  const resetCopy = () => {
    copyAttempt++;
    if (copyTimer !== undefined) {
      clearTimeout(copyTimer);
      copyTimer = undefined;
    }
    copy.textContent = COPY_LABEL;
  };
  const writeCopy = async (text, manual) => {
    if (!text) return;
    resetCopy();
    const attempt = copyAttempt;
    let label = "Copied";
    try {
      if (!navigator.clipboard?.writeText) throw new Error();
      await navigator.clipboard.writeText(text);
    } catch {
      label = manual ? "Use system copy" : "Copy blocked: click here or press ⌘C";
    }
    if (attempt !== copyAttempt) return;
    copy.textContent = label;
    copyTimer = setTimeout(() => {
      if (attempt === copyAttempt) resetCopy();
    }, label === "Copied" ? 2000 : 8000);
  };
  const decodeOsc52 = data => {
    if (typeof data !== "string" || !data.startsWith(";")) return null;
    const payload = data.slice(1);
    if (!payload || payload.length > MAX_OSC52 || payload.length % 4 !== 0 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) return null;
    try {
      const raw = atob(payload);
      const bytes = Uint8Array.from(raw, ch => ch.charCodeAt(0));
      return utf8.decode(bytes) || null;
    } catch {
      return null;
    }
  };
  const trackMouse = (view, text) => {
    const match = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/.exec(text);
    if (!match) return;
    const code = Number(match[1]);
    const col = Number(match[2]);
    const row = Number(match[3]);
    const kind = match[4];
    if (code === 0 && kind === "M") {
      const now = performance.now();
      const doubleClick = !!lastPress && lastPress.view === view &&
        lastPress.col === col && lastPress.row === row && now - lastPress.at < 500;
      lastPress = { view, col, row, at: now };
      gesture = { view, state: "down", motions: 0, doubleClick };
    } else if (code === 32 && kind === "M") {
      if (gesture?.view === view && gesture.state === "down") gesture.motions++;
    } else if (code === 0 && kind === "m") {
      if (gesture?.view !== view || gesture.state !== "down") return;
      gesture = gesture.motions > 0 || gesture.doubleClick
        ? { view, state: "open", until: performance.now() + Math.min(15000, 2000 + 50 * gesture.motions) }
        : undefined;
    }
  };
  const copyText = () => !finished && selected ? (selected.term.hasSelection() ? selected.term.getSelection() : selected.copied) : "";
  const updateCopy = () => { copy.disabled = !navigator.clipboard || !copyText(); };
  const teardownCopy = () => {
    cancelGesture();
    for (const view of views.values()) view.copied = "";
    resetCopy();
    updateCopy();
  };
  const drop = id => {
    if (dropped.has(id)) return;
    dropped.add(id);
    const view = views.get(id);
    if (!view) return;
    cancelGesture(view);
    view.copied = "";
    if (view === selected) {
      resetCopy();
      updateCopy();
    }
  };
  const revoke = () => {
    if (revoked) return;
    revoked = true;
    teardownCopy();
  };
  window.addEventListener("blur", () => cancelGesture());
  document.addEventListener("visibilitychange", () => { if (document.hidden) cancelGesture(); });
  copy.onclick = async () => {
    const text = copyText();
    if (!text) return;
    await writeCopy(text, true);
    selected?.term.focus();
  };
  function reveal(id) {
    cancelGesture();
    resetCopy();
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
  const join = (...parts) => parts.filter(Boolean).join(" · ");
  const formatReset = iso => {
    if (!iso) return "";
    const at = new Date(iso);
    if (Number.isNaN(at.getTime())) return "";
    const now = new Date();
    const sameDay = at.getFullYear() === now.getFullYear() &&
      at.getMonth() === now.getMonth() && at.getDate() === now.getDate();
    return sameDay
      ? at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
      : at.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  };
  const usageText = sample => {
    const time = formatReset(sample?.resetsAt);
    return time ? "usage limit, resets " + time : "usage limit";
  };
  const alertLabel = (reason, sample) => reason === "out-of-allowance" ? usageText(sample) : reason;
  function render() {
    const list = byId("attention");
    const unavailable = snapshot?.available === false;
    const suffix = key === "manual" || revoked || !connected || unavailable ? ""
      : finished ? "finished"
        : snapshot?.available && snapshot.heading ? snapshot.heading : "";
    byId("title").textContent = suffix ? title + " · " + suffix : title;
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
        view.chip.hidden = false;
        view.term.options.disableStdin = true;
      }
      return;
    }
    const urgent = new Map();
    const problems = [];
    const question = snapshot?.question;
    if (question) urgent.set("question/" + question.id, { id: views.has("control") ? "control" : question.agent, label: "needs-decision" });
    for (const [id, view] of views) {
      if (id === "control") {
        const coord = snapshot?.coord;
        view.chip.textContent = !connected ? "reconnecting" : coord?.state || "checking";
        view.chip.hidden = false;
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
        view.chip.hidden = false;
        view.chip.className = "muted";
        view.term.options.disableStdin = true;
        continue;
      }
      const sample = connected && snapshot?.available ? snapshot.samples.find(item => item.id === id) : undefined;
      const state = sample?.status || "no-data";
      const step = sample?.step || "";
      const reasons = sample?.reasons || [];
      for (const reason of reasons) {
        if (reason !== "needs-decision") urgent.set(id + "/" + reason, { id, label: alertLabel(reason, sample) });
      }
      for (const reason of sample?.cleared || []) episodes.delete(id + "/" + reason);
      const stopText = sample?.reason
        ? "stopped: " + (sample.reason === "usage limit" ? usageText(sample) : sample.reason)
        : "stopped";
      let label;
      let problem = "";
      if (state === "gone" || state === "blocked-permission" || state === "needs-decision") {
        label = join(state, step);
      } else if (state === "out-of-allowance") {
        label = join(usageText(sample), step);
      } else if (state === "working" || state === "assigned") {
        label = step || (state === "working" ? "working" : "");
      } else if (state === "idle") {
        label = "idle";
      } else if (state === "none") {
        label = "";
      } else if (state === "checking") {
        label = join(step, "checking");
      } else if (state === "not-started") {
        label = join(step, "not started");
      } else if (state === "stopped") {
        label = join(step, stopText);
        problem = stopText;
      } else if (state === "on-hold") {
        label = join(step, "on hold");
        problem = "on hold";
      } else if (state === "quiet") {
        label = join(step, "quiet");
        problem = "quiet";
      } else {
        label = "no data";
        problem = "no data";
      }
      if (problem && !reasons.length) problems.push({ id, label: problem });
      view.chip.textContent = join(label, view.verified ? "" : "reconnecting");
      view.chip.hidden = !view.chip.textContent;
      view.chip.className = reasons.length ? "urgent" : state === "working" ? "working" : problem ? "muted" : "";
    }
    if (connected && snapshot?.available) {
      for (const episode of episodes) {
        if (episode.startsWith("question/") && !urgent.has(episode)) episodes.delete(episode);
      }
    }
    const n = urgent.size;
    const count = n + " need" + (n === 1 ? "s" : "") + " attention";
    byId("count").textContent = count;
    document.title = `${n ? "(" + n + ") " : problems.length ? "(?) " : ""}${title} · Coord`;
    const color = n ? "#ffaf45" : problems.length ? "#9caec2" : "#74dfb8";
    byId("icon").href = "data:image/svg+xml," + encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="16" fill="${color}"/><text x="16" y="23" text-anchor="middle" font-size="20">${n || (problems.length ? "?" : "✓")}</text></svg>`);
    const signature = JSON.stringify([[...urgent], problems]);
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
    if (changed) {
      for (const { id, label } of problems) {
        const entry = element("button", list, id + " · " + label);
        entry.className = "muted";
        entry.onclick = () => reveal(id);
      }
    }
    if (connected && snapshot?.available) seeded = true;
    save();
  }

  for (const agent of agents) {
    const { id, fontSize, fontFamily } = agent;
    const theme = themes[agent.theme];
    const tab = element("button", byId("tabs"), id === "control" ? "Coord" : id);
    tab.setAttribute("role", "tab");
    const chip = element("span", tab);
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
      if (!connected || revoked || dropped.has(id) || !view.verified || socket?.readyState !== WebSocket.OPEN) return false;
      if (socket.bufferedAmount > 1048576) { socket.close(); return false; }
      socket.send(data);
      return true;
    };
    const size = () => {
      if (view === selected && panel.clientWidth && panel.clientHeight) send(JSON.stringify({ cols: term.cols, rows: term.rows }));
    };
    const view = { tab, panel, term, chip, verified: false, copied: "", fit() {
      if (view === selected && panel.clientWidth && panel.clientHeight) { addon.fit(); size(); }
    } };
    if (id === "control") { view.note = element("pre", panel); view.note.hidden = true; }
    views.set(id, view);
    let socket;
    tab.onclick = () => reveal(id);
    term.onData(text => {
      if (send(new TextEncoder().encode(text)) && view === selected && !finished) trackMouse(view, text);
    });
    term.onBinary(text => send(Uint8Array.from(text, char => char.charCodeAt(0))));
    term.onSelectionChange(() => {
      if (term.hasSelection() && term.getSelection()) {
        view.copied = "";
        cancelGesture(view);
        if (view === selected) resetCopy();
      }
      updateCopy();
    });
    term.attachCustomKeyEventHandler(event => {
      if (event.type !== "keydown" || !event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ||
          event.key.toLowerCase() !== "c") return true;
      if (view !== selected || finished || term.hasSelection() || !view.copied) return true;
      event.preventDefault();
      void writeCopy(view.copied, true);
      return false;
    });
    term.parser.registerOscHandler(52, data => {
      if (!gesture || gesture.view !== view || gesture.state !== "open") return true;
      if (performance.now() > gesture.until) {
        gesture = undefined;
        return true;
      }
      if (view !== selected || !view.verified || !connected || document.hidden === true ||
          dropped.has(id) || revoked || finished) return true;
      const text = decodeOsc52(data);
      if (!text) return true;
      gesture = undefined;
      view.copied = text;
      updateCopy();
      void writeCopy(text, false);
      return true;
    });
    new ResizeObserver(view.fit).observe(panel);
    const verify = ok => {
      view.verified = ok;
      term.options.disableStdin = !ok;
      if (!ok) cancelGesture(view);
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
        if (code === REVOKED) revoke();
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
      if (message.finished) {
        finished = message.finished;
        teardownCopy();
      }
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
      connected = false;
      snapshot = undefined;
      duplicate = code === DUPLICATE;
      moved = duplicate && !!reason;
      cancelGesture();
      if (code === REVOKED || duplicate) revoke();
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
