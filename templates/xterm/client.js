/* The owner page: one terminal per agent and a list of what needs the owner. No build step, no inline script. */
(() => {
  "use strict";
  const REVOKED = 4001;
  const MAX_INPUT = 1024 * 1024;
  const LABELS = {
    gone: "Gone", "blocked-permission": "Needs permission", "out-of-allowance": "Out of allowance",
    "needs-decision": "Needs your decision", working: "Working", idle: "Idle", unknown: "Unknown"
  };
  const $ = (id) => document.getElementById(id);
  const encoder = new TextEncoder();
  const views = new Map();
  let title = "coord";
  let selected = null;
  let entries = [];
  let connected = false;
  let ended = false;

  /** Text only: every label comes from the server and none is markup. */
  const element = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  };

  /** Keep a socket open until coord withdraws the page. */
  const connect = (path, handlers) => {
    let wait = 500;
    const open = () => {
      const socket = new WebSocket(`ws://${location.host}${location.pathname}${path}`);
      socket.binaryType = "arraybuffer";
      socket.onopen = () => { wait = 500; handlers.open(socket); };
      socket.onmessage = (event) => handlers.message(event.data, socket);
      socket.onclose = (event) => {
        if (event.code === REVOKED) ended = true;
        handlers.close();
        if (ended) return;
        setTimeout(open, wait);
        wait = Math.min(wait * 2, 5000);
      };
    };
    open();
  };

  // ---------------------------------------------------------- terminals ----

  const fit = (view) => {
    const size = view.fit.proposeDimensions();
    if (!size || !(size.cols >= 2) || !(size.rows >= 1)) return;
    view.fit.fit();
    const { cols, rows } = view.terminal;
    const next = `${cols}x${rows}`;
    if (view.socket === null || view.sent === next) return;
    view.sent = next;
    view.socket.send(JSON.stringify({ type: "resize", cols, rows }));
  };

  const notice = (view, text) => {
    const changed = view.notice.hidden === (text !== "");
    view.notice.textContent = text;
    view.notice.hidden = text === "";
    if (changed) fit(view);
  };

  const setLive = (view, live) => {
    view.live = live;
    view.terminal.options.disableStdin = !live;
  };

  const type = (view, bytes) => {
    if (!view.live || view.socket === null) return;
    if (bytes.length > MAX_INPUT) notice(view, "That paste is larger than 1 MB, so nothing was sent.");
    else view.socket.send(bytes);
  };

  const select = (id) => {
    selected = id;
    for (const [agent, view] of views) {
      const current = agent === id;
      view.pane.className = current ? "pane selected" : "pane";
      view.tab.setAttribute("aria-selected", String(current));
      view.tab.tabIndex = current ? 0 : -1;
    }
    fit(views.get(id));
    views.get(id).terminal.focus();
  };

  const addView = (agent) => {
    const terminal = new Terminal({
      theme: agent.theme, fontFamily: agent.fontFamily, fontSize: agent.fontSize, scrollback: 0, disableStdin: true,
      minimumContrastRatio: 4.5, macOptionClickForcesSelection: true
    });
    const host = element("div", { className: "terminal-host" });
    host.style.background = agent.theme.background;
    const view = {
      terminal, host, fit: new FitAddon.FitAddon(), socket: null, live: false, sent: "", state: "unknown",
      notice: element("p", { className: "notice", textContent: "Connecting…" }),
      chip: element("span", { className: "chip", textContent: LABELS.unknown }),
      label: agent.label
    };
    view.tab = element("button", { type: "button", id: `tab-${agent.id}`, onclick: () => select(agent.id) },
      element("span", { textContent: agent.label }), view.chip);
    view.tab.setAttribute("role", "tab");
    view.tab.setAttribute("aria-controls", `pane-${agent.id}`);
    view.pane = element("section", { id: `pane-${agent.id}`, className: "pane" }, view.notice, host);
    view.pane.setAttribute("role", "tabpanel");
    view.pane.setAttribute("aria-labelledby", `tab-${agent.id}`);
    views.set(agent.id, view);
    $("tabs").append(view.tab);
    $("panes").append(view.pane);
    terminal.loadAddon(view.fit);
    terminal.open(host);
    terminal.onData((data) => type(view, encoder.encode(data)));
    terminal.onBinary((data) => type(view, Uint8Array.from(data, (char) => char.charCodeAt(0))));
    terminal.attachCustomKeyEventHandler((event) => {
      // Ctrl+C belongs to the agent, so Linux copies with Ctrl+Shift+C. macOS keeps Command+C.
      if (event.type !== "keydown" || !event.ctrlKey || !event.shiftKey || event.code !== "KeyC" || !terminal.hasSelection()) return true;
      event.preventDefault();
      void navigator.clipboard.writeText(terminal.getSelection());
      return false;
    });
    connect(`view/${agent.id}`, {
      open: (socket) => { view.socket = socket; view.sent = ""; fit(view); },
      message: (data) => {
        if (typeof data !== "string") return terminal.write(new Uint8Array(data));
        const message = JSON.parse(data);
        setLive(view, message.state === "live");
        if (message.fresh) terminal.reset();
        notice(view, { live: "", waiting: "This agent is open in another tab of this page. It moves here when that tab closes.",
          connecting: "Connecting…" }[message.state] ?? `Reconnecting… ${message.reason}`);
      },
      close: () => {
        view.socket = null;
        setLive(view, false);
        notice(view, ended ? "coord closed this page. Run coord attach to open a new one." : "Disconnected. Reconnecting…");
      }
    });
  };

  const showPage = (page) => {
    title = page.title;
    for (const agent of page.agents) {
      const view = views.get(agent.id);
      if (view === undefined) addView(agent);
      else {
        view.host.style.background = agent.theme.background;
        Object.assign(view.terminal.options, { theme: agent.theme, fontFamily: agent.fontFamily, fontSize: agent.fontSize });
        fit(view);
      }
    }
    if (selected === null && page.agents.length > 0) select(page.agents[0].id);
  };

  $("tabs").addEventListener("keydown", (event) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (step === undefined) return;
    const ids = [...views.keys()];
    const next = ids[(ids.indexOf(selected) + step + ids.length) % ids.length];
    select(next);
    // Stay in the tab list: moving into the terminal would send the next arrow key to the agent.
    views.get(next).tab.focus();
  });

  // ---------------------------------------------------------- attention ----

  const store = (key, value) => { try { sessionStorage.setItem(key, value); } catch { /* private mode: no memory across reloads */ } };
  const recall = (key) => { try { return sessionStorage.getItem(key); } catch { return null; } };
  /** Everything already shown once. Null until the first status, which never alerts. */
  let seen = JSON.parse(recall("coord-seen") ?? "null");
  let notifying = recall("coord-notify") === "on";
  const canNotify = typeof Notification === "function";

  const drawNotify = () => {
    const button = $("notify");
    button.hidden = !canNotify || (notifying && Notification.permission === "granted");
    button.disabled = canNotify && Notification.permission === "denied";
    button.textContent = button.disabled ? "Notifications are blocked in this browser" : "Notify me";
  };
  $("notify").onclick = async () => {
    notifying = await Notification.requestPermission() === "granted";
    store("coord-notify", notifying ? "on" : "off");
    drawNotify();
  };

  const about = (entry) => entry.agent === null ? entry.text : `${views.get(entry.agent)?.label ?? entry.agent}: ${entry.text}`;

  const alertNew = () => {
    const known = new Set(seen ?? []);
    for (const entry of entries) {
      if (seen === null || known.has(entry.id) || !notifying || !canNotify || Notification.permission !== "granted") continue;
      const alert = new Notification(title, { body: about(entry), tag: entry.id });
      alert.onclick = () => { window.focus(); if (entry.agent !== null) select(entry.agent); };
    }
    seen = [...new Set([...known, ...entries.map((entry) => entry.id)])].slice(-200);
    store("coord-seen", JSON.stringify(seen));
  };

  const draw = () => {
    const count = entries.length;
    $("attention").className = count > 0 ? "waiting" : "";
    $("entries").replaceChildren(...entries.map((entry) => element("li", {}, entry.agent === null
      ? element("span", { tabIndex: 0, textContent: about(entry) })
      : element("button", { type: "button", textContent: about(entry), onclick: () => select(entry.agent) }))));
    const unknown = [];
    for (const view of views.values()) {
      const state = connected ? view.state : "unknown";
      view.chip.dataset.state = state;
      view.chip.textContent = LABELS[state];
      if (state === "unknown") unknown.push(view.label);
    }
    const needs = count === 1 ? "1 thing needs you" : count > 1 ? `${count} things need you`
      : unknown.length > 0 ? "Nothing is known to need you" : "Nothing needs you";
    $("summary").textContent = ended ? "This page was closed by coord" : connected ? needs : `Disconnected. Last known: ${needs.toLowerCase()}`;
    $("unknown").hidden = unknown.length === 0;
    $("unknown").textContent = `Status unknown: ${unknown.join(", ")}`;
    document.title = `${count > 0 ? `(${count}) ` : ""}${title}`;
    const color = count > 0 ? "f0a94a" : connected ? "3fa66b" : "7d8594";
    $("favicon").href = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Ccircle cx='8' cy='8' r='7' fill='%23${color}'/%3E%3C/svg%3E`;
  };

  connect("status", {
    open: () => { connected = true; },
    message: (data, socket) => {
      const message = JSON.parse(data);
      if (message.type === "page") {
        showPage(message);
        socket.send(JSON.stringify({ type: "ready" }));
      } else {
        for (const { id, state } of message.agents) views.get(id).state = state;
        entries = message.entries;
        alertNew();
      }
      draw();
    },
    close: () => { connected = false; draw(); }
  });

  let resizing;
  new ResizeObserver(() => {
    clearTimeout(resizing);
    resizing = setTimeout(() => { for (const view of views.values()) fit(view); }, 50);
  }).observe($("panes"));
  drawNotify();
})();
