(() => {
  const bannerCount = document.getElementById("banner-count");
  const bannerList = document.getElementById("banner-list");
  const tabs = document.getElementById("tabs");
  const panes = document.getElementById("panes");
  const notifyButton = document.getElementById("notify-opt-in");
  const views = new Map();
  const seenEpisodes = new Set();
  let notifyEnabled = false;
  let seeded = false;
  let themes = {};
  let activeAgent = null;

  const text = (value) => {
    const node = document.createElement("span");
    node.textContent = String(value ?? "");
    return node;
  };

  const favicon = (count) => {
    const canvas = document.createElement("canvas");
    canvas.width = 32; canvas.height = 32;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = count > 0 ? "#b91c1c" : "#1d4ed8";
    ctx.fillRect(0, 0, 32, 32);
    ctx.fillStyle = "#fff";
    ctx.font = "20px sans-serif";
    ctx.fillText(String(Math.min(count, 9)), 10, 23);
    let link = document.querySelector("link[rel='icon']");
    if (!link) {
      link = document.createElement("link");
      link.rel = "icon";
      document.head.appendChild(link);
    }
    link.href = canvas.toDataURL("image/png");
  };

  const reveal = (agentId) => {
    activeAgent = agentId;
    for (const [id, view] of views) {
      const selected = id === agentId;
      view.tab.setAttribute("aria-selected", selected ? "true" : "false");
      view.pane.classList.toggle("active", selected);
      if (selected) {
        view.fit.fit();
        view.term.focus();
        if (view.socket && view.socket.readyState === 1) {
          view.socket.send(JSON.stringify({ type: "resize", cols: view.term.cols, rows: view.term.rows }));
        }
      }
    }
  };

  const renderAttention = (payload) => {
    const chips = Array.isArray(payload.chips) ? payload.chips : [];
    const questions = chips.filter((chip) => String(chip.id ?? "").startsWith("question:"));
    const attention = chips.filter((chip) => chip.agentId && chip.state !== "idle" && chip.state !== "working" && chip.state !== "needs-decision");
    const count = questions.length + attention.length;
    bannerCount.textContent = `Attention ${count}`;
    bannerList.replaceChildren();
    for (const chip of chips) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.appendChild(text(chip.label));
      if (chip.agentId) button.addEventListener("click", () => reveal(chip.agentId));
      item.appendChild(button);
      bannerList.appendChild(item);
    }
    document.title = count > 0 ? `(${count}) coord owner UI` : "coord owner UI";
    favicon(count);
    for (const chip of chips) {
      if (!chip.agentId) continue;
      const view = views.get(chip.agentId);
      if (!view) continue;
      view.chip.textContent = chip.state;
      const episode = `${chip.agentId}:${chip.state}:${chip.id}`;
      const interesting = chip.state !== "idle" && chip.state !== "working";
      if (seeded && notifyEnabled && interesting && !seenEpisodes.has(episode) && typeof Notification === "function") {
        try { new Notification(chip.label); } catch { /* denied or unavailable */ }
      }
      if (interesting) seenEpisodes.add(episode);
      if (!interesting) {
        for (const key of [...seenEpisodes]) if (key.startsWith(`${chip.agentId}:`)) seenEpisodes.delete(key);
      }
    }
    seeded = true;
  };

  const connectAgent = (agent) => {
    const tab = document.createElement("button");
    tab.type = "button";
    tab.appendChild(text(agent.id));
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.textContent = "unknown";
    tab.appendChild(chip);
    tab.addEventListener("click", () => reveal(agent.id));
    tabs.appendChild(tab);

    const pane = document.createElement("section");
    pane.className = "pane";
    pane.setAttribute("aria-label", agent.id);
    const termHost = document.createElement("div");
    termHost.className = "term";
    pane.appendChild(termHost);
    panes.appendChild(pane);

    const theme = themes[agent.theme] || themes.Basic || {};
    const term = new Terminal({
      fontFamily: agent.fontFamily || "monospace",
      fontSize: agent.fontSize || 16,
      theme,
      convertEol: false
    });
    const fit = new FitAddon.FitAddon();
    term.loadAddon(fit);
    term.open(termHost);
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(`${protocol}//${location.host}${location.pathname.replace(/\/?$/, "/")}ws?agent=${encodeURIComponent(agent.id)}`);
    socket.binaryType = "arraybuffer";
    socket.addEventListener("open", () => {
      fit.fit();
      socket.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
      socket.send(JSON.stringify({ type: "ready" }));
    });
    socket.addEventListener("message", (event) => {
      if (typeof event.data === "string") {
        try {
          const message = JSON.parse(event.data);
          if (message.type === "status") chip.textContent = message.state || chip.textContent;
          if (message.type === "reconnecting") chip.textContent = "reconnecting";
        } catch { term.write(event.data); }
        return;
      }
      term.write(new Uint8Array(event.data));
    });
    socket.addEventListener("close", () => { chip.textContent = "unknown"; });
    term.onData((data) => {
      if (socket.readyState === 1) socket.send(JSON.stringify({ type: "input", data }));
    });
    term.onBinary((data) => {
      if (socket.readyState === 1) socket.send(JSON.stringify({ type: "binary", data }));
    });
    const observer = new ResizeObserver(() => {
      if (!pane.classList.contains("active")) return;
      fit.fit();
      if (socket.readyState === 1 && term.cols > 0 && term.rows > 0) {
        socket.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
      }
    });
    observer.observe(termHost);
    views.set(agent.id, { tab, pane, term, fit, socket, chip });
  };

  notifyButton.addEventListener("click", async () => {
    if (typeof Notification !== "function") return;
    const permission = await Notification.requestPermission();
    notifyEnabled = permission === "granted";
  });

  const boot = async () => {
    const themeResponse = await fetch("themes.json", { cache: "no-store" });
    themes = await themeResponse.json();
    const sessionResponse = await fetch("session", { cache: "no-store" });
    const session = await sessionResponse.json();
    for (const agent of session.agents || []) connectAgent(agent);
    if ((session.agents || [])[0]) reveal(session.agents[0].id);
    const status = new EventSource("status");
    status.addEventListener("message", (event) => {
      try { renderAttention(JSON.parse(event.data)); } catch { /* ignore malformed status */ }
    });
    status.addEventListener("error", () => {
      bannerCount.textContent = "Attention unknown";
    });
    await fetch("ack", { method: "POST", cache: "no-store" });
  };

  void boot();
})();
