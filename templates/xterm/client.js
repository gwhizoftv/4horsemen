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
  const [{ key, generation, coord, agents }, themes] = await Promise.all([load("config"), load("themes.json")]);
  const title = key === "manual" ? "Manual" : "Issue #" + key;
  byId("title").textContent = title;
  const views = new Map();
  const connection = path => new WebSocket("ws://" + location.host + location.pathname + path);
  const notify = byId("notify");
  const copy = byId("copy");
  const tabsEl = byId("tabs");
  const finishedEl = byId("finished");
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
  let finished = false;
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
  const updateCopy = () => { copy.disabled = finished || !navigator.clipboard || !selected?.term.hasSelection?.(); };
  copy.onclick = async () => {
    if (!selected || finished) return;
    try { await navigator.clipboard.writeText(selected.term.getSelection()); }
    catch { copy.textContent = "Use system copy"; }
    selected.term.focus();
  };
  function reveal(id) {
    if (!views.has(id)) return;
    selected = views.get(id);
    for (const view of views.values()) {
      const active = view === selected && !finished;
      view.tab.setAttribute("aria-selected", String(view === selected));
      view.panel.setAttribute("aria-hidden", String(!active));
      view.panel.inert = !active;
    }
    selected.tab.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (!finished) {
      selected.fit();
      if (!selected.stateOnly) selected.term.focus();
    }
    updateCopy();
  }

  function renderCoordState(view, coordState) {
    if (!view.stateBox) return;
    const running = connected && !revoked && !finished && coordState?.state === "running";
    view.stateOnly = !running;
    view.termBox.hidden = !running;
    view.stateBox.hidden = running;
    if (running) {
      view.chip.textContent = "running" + (view.verified ? "" : " · reconnecting");
      view.chip.className = "working";
      return;
    }
    const state = coordState?.state || "not-running";
    const sig = JSON.stringify(coordState || null);
    if (view.stateBox.dataset.signature !== sig) {
      view.stateBox.replaceChildren();
      view.stateBox.dataset.signature = sig;
      if (state === "starting") {
        element("h2", view.stateBox, "Coordinator is starting…");
      } else if (state === "stopped") {
        const exitNote = coordState.exitCode !== null && coordState.exitCode !== undefined
          ? "Coordinator stopped (exit code " + coordState.exitCode + ")."
          : "Coordinator stopped.";
        element("h2", view.stateBox, exitNote);
        if (Array.isArray(coordState.lines) && coordState.lines.length) {
          element("pre", view.stateBox, coordState.lines.join("\n")).className = "coord-log";
        }
        if (coordState.resumeCommand) {
          const hint = element("p", view.stateBox, "Resume: ");
          element("code", hint, coordState.resumeCommand);
        }
      } else {
        element("h2", view.stateBox, "Coordinator is not running.");
        if (coordState?.resumeCommand) {
          const hint = element("p", view.stateBox, "Resume: ");
          element("code", hint, coordState.resumeCommand);
        }
      }
    }
    if (state === "starting") {
      view.chip.textContent = "starting";
      view.chip.className = "unknown";
    } else if (state === "stopped") {
      view.chip.textContent = coordState.exitCode !== null && coordState.exitCode !== undefined
        ? "stopped (" + coordState.exitCode + ")"
        : "stopped";
      view.chip.className = coordState.exitCode ? "urgent" : "unknown";
    } else {
      view.chip.textContent = "not running";
      view.chip.className = "unknown";
    }
  }

  function renderFinished() {
    tabsEl.hidden = true;
    finishedEl.hidden = false;
    for (const view of views.values()) {
      view.panel.setAttribute("aria-hidden", "true");
      view.panel.inert = true;
      view.term.options.disableStdin = true;
      view.chip.textContent = "complete";
    }
    const prUrl = typeof snapshot?.prUrl === "string" && /^https:\/\/\S+$/.test(snapshot.prUrl)
      ? snapshot.prUrl
      : null;
    const reportText = snapshot?.report || "Issue complete.";
    const sig = JSON.stringify([reportText, prUrl]);
    if (finishedEl.dataset.signature !== sig) {
      finishedEl.replaceChildren();
      finishedEl.dataset.signature = sig;
      element("h2", finishedEl, title + " complete");
      if (prUrl) {
        const p = element("p", finishedEl, "Pull request: ");
        const link = element("a", p, prUrl);
        link.href = prUrl;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.setAttribute("rel", "noopener noreferrer");
      }
      element("pre", finishedEl, reportText).className = "finished-report";
    }
    byId("count").textContent = title + " complete (read-only)";
    byId("attention").replaceChildren();
    document.title = title + " · Complete";
    byId("icon").href = "data:image/svg+xml," + encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="16" fill="#74dfb8"/><text x="16" y="23" text-anchor="middle" font-size="20">✓</text></svg>');
    updateCopy();
  }

  function render() {
    const list = byId("attention");
    if (revoked) {
      const command = key === "manual" ? "coord manual" : "coord attach " + key;
      const remoteHint = key === "manual" ? "coord manual" : "coord remote or " + command;
      byId("count").textContent = moved
        ? "This session moved to another window. Run " + remoteHint + " to reopen it here."
        : duplicate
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
    if (finished) {
      renderFinished();
      return;
    }
    tabsEl.hidden = false;
    finishedEl.hidden = true;
    const urgent = new Map();
    const unknown = [];
    const question = snapshot?.question;
    if (question) {
      urgent.set("question/" + question.id, {
        id: question.agent,
        target: views.has("control") ? "control" : question.agent,
        label: "needs-decision"
      });
    }
    for (const [id, view] of views) {
      if (id === "control") {
        renderCoordState(view, snapshot?.coordinator);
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
        if (reason !== "needs-decision") urgent.set(id + "/" + reason, { id, target: id, label: reason });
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
    for (const [episode, { id, target, label }] of urgent) {
      const text = (id || title) + " · " + label;
      const openTarget = target || id;
      if (changed) {
        const entry = element(openTarget ? "button" : "span", list, text);
        entry.className = "urgent";
        if (openTarget) entry.onclick = () => reveal(openTarget);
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

  function addTab(item, isControl) {
    const { id, fontSize, fontFamily } = item;
    const label = isControl ? (item.label || "Coord") : id;
    const theme = themes[item.theme] || themes.Basic || {};
    const tab = element("button", tabsEl, label);
    tab.setAttribute("role", "tab");
    const chip = element("span", tab, isControl ? "not running" : "unknown");
    const panel = element("article", byId("panels"));
    panel.id = "panel-" + id;
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-label", label);
    tab.setAttribute("aria-controls", panel.id);
    panel.style.background = theme.background;
    const termBox = isControl ? element("div", panel) : panel;
    if (isControl) termBox.className = "term-box";
    const stateBox = isControl ? element("div", panel) : null;
    if (stateBox) stateBox.className = "coord-state";
    const term = new Terminal({ theme, fontSize, fontFamily, disableStdin: true, cursorBlink: true,
      macOptionClickForcesSelection: true, altClickMovesCursor: false });
    const addon = new FitAddon.FitAddon();
    term.loadAddon(addon);
    term.open(termBox);
    let socket;
    let boundToken = null;
    const send = data => {
      if (!connected || revoked || finished || dropped.has(id) || !view.verified || socket?.readyState !== WebSocket.OPEN) return;
      if (socket.bufferedAmount > 1048576) socket.close();
      else socket.send(data);
    };
    const size = () => {
      if (view === selected && !view.stateOnly && panel.clientWidth && panel.clientHeight) {
        send(JSON.stringify({ cols: term.cols, rows: term.rows }));
      }
    };
    const view = {
      tab, panel, term, chip, termBox, stateBox, stateOnly: isControl,
      verified: false,
      fit() {
        if (view === selected && !view.stateOnly && panel.clientWidth && panel.clientHeight) {
          addon.fit();
          size();
        }
      },
      disconnect() {
        boundToken = null;
        if (socket) {
          const closing = socket;
          socket = undefined;
          try { closing.close(); } catch { /* ignore */ }
        }
        verify(false);
      }
    };
    views.set(id, view);
    tab.onclick = () => reveal(id);
    if (isControl) {
      panel.addEventListener?.("paste", event => {
        if (!view.verified || !boundToken) return;
        const pasted = event.clipboardData?.getData("text");
        if (typeof pasted === "string" && pasted.length) {
          event.preventDefault();
          event.stopPropagation();
          send(JSON.stringify({ token: boundToken, paste: pasted }));
        }
      }, true);
      term.onData(text => {
        if (!boundToken) return;
        if (text.startsWith("\x1b[200~") && text.endsWith("\x1b[201~")) {
          send(JSON.stringify({ token: boundToken, paste: text.slice(6, -6) }));
        } else {
          send(JSON.stringify({ token: boundToken, key: text }));
        }
      });
      term.onBinary(text => {
        if (!boundToken) return;
        send(JSON.stringify({ token: boundToken, key: text }));
      });
    } else {
      term.onData(text => send(new TextEncoder().encode(text)));
      term.onBinary(text => send(Uint8Array.from(text, char => char.charCodeAt(0))));
    }
    term.onSelectionChange(updateCopy);
    new ResizeObserver(view.fit).observe(panel);
    const verify = ok => {
      view.verified = ok;
      term.options.disableStdin = !ok || finished;
      if (ok) view.fit();
      render();
    };
    view.connect = () => {
      if (revoked || finished || dropped.has(id) || !connected) return;
      if (isControl) {
        const coordInfo = snapshot?.coordinator;
        if (coordInfo?.state !== "running" || !coordInfo.token) {
          if (socket) view.disconnect();
          return;
        }
        if (socket && boundToken === coordInfo.token) return;
        if (socket) view.disconnect();
        boundToken = coordInfo.token;
      } else if (socket) {
        return;
      }
      const activeSocket = connection(feedId + "/term/" + id);
      socket = activeSocket;
      activeSocket.binaryType = "arraybuffer";
      activeSocket.onopen = () => term.reset();
      activeSocket.onmessage = ({ data }) => {
        if (typeof data === "string") verify(JSON.parse(data).verified === true);
        else term.write(new Uint8Array(data));
      };
      activeSocket.onclose = ({ code }) => {
        if (socket === activeSocket) socket = undefined;
        if (!isControl && code === DROPPED) dropped.add(id);
        if (code === REVOKED) revoked = true;
        verify(false);
        const shouldRetry = !revoked && !finished && !dropped.has(id) &&
          (!isControl || snapshot?.coordinator?.state === "running");
        if (shouldRetry) setTimeout(view.connect, 2000);
      };
    };
  }

  if (key !== "manual") {
    addTab(coord || { id: "control", label: "Coord", theme: "Basic",
      fontSize: agents[0]?.fontSize, fontFamily: agents[0]?.fontFamily }, true);
  }
  for (const agent of agents) addTab(agent, false);
  reveal(views.has("control") ? "control" : agents[0].id);
  render();

  function subscribe() {
    if (revoked) return;
    const feed = connection("status");
    feed.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      for (const id of message.dropped || []) dropped.add(id);
      if (message.ready) {
        feedId = message.feed;
        connected = true;
        for (const [id, view] of views) {
          if (id !== "control") view.connect();
        }
      } else {
        snapshot = message;
        if (message.finished) {
          finished = true;
          for (const view of views.values()) view.disconnect();
        } else if (views.has("control")) {
          views.get("control").connect();
        }
      }
      render();
    };
    feed.onclose = ({ code, reason }) => {
      connected = false;
      if (!finished) snapshot = undefined;
      duplicate = code === DUPLICATE;
      moved = duplicate && reason === "moved";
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
