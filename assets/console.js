// Static transport for the public-facing console preview.
const trendsConsolePreview = (() => {
  const script = new URL(document.currentScript.src);
  const path = new URL("snapshot.json", script);
  // Share the build version so an updated page cannot reuse an old snapshot.
  path.search = script.search;
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" });
  const times = { trades: "received_at_utc", orders: "updated_at_utc", executions: "executed_at_utc" };
  let snapshot;

  async function api(request, options) {
    if (options?.method && options.method !== "GET" || request.startsWith("control/"))
      throw Error("Operator controls are disabled in this preview.");
    snapshot ??= fetch(path, { credentials: "omit", redirect: "error" }).then((response) => {
      if (!response.ok) throw Error("Couldn't load the sample snapshot.");
      return response.json();
    }).catch((error) => {
      snapshot = null;
      throw error;
    });
    const data = await snapshot;
    const [resource, query] = request.split("?"), params = new URLSearchParams(query);
    const decision = (id) => {
      const match = data.decisions.find((record) => record.id === id);
      if (!match) throw Error("This decision is outside the sample.");
      return match;
    };
    if (resource === "status") return data.status;
    if (resource === "decisions")
      return [...data.decisions].reverse().map(({ id, ts, origin, status, target }) => ({ id, ts, origin, status, target }));
    if (resource.startsWith("decisions/")) return decision(decodeURIComponent(resource.slice("decisions/".length)));
    if (resource === "history") {
      const selected = params.has("decision") ? decision(params.get("decision")) : null;
      const stop = selected?.time ?? data.status.server_time;
      const prices = data.prices.filter(({ t }) => t <= stop).slice(-336);
      return { prices, features: data.features.filter(({ t }) => t <= stop), channels: selected?.channels ?? data.channels };
    }
    if (resource === "ledger") {
      const day = date.format(new Date(data.status.server_time * 1000));
      const from = params.get("from") || day, through = params.get("to") || day;
      if (from > through) throw Error("Choose From on or before Through.");
      return Object.fromEntries(Object.entries(data.ledger).map(([kind, rows]) => [kind, rows.filter((row) => {
        const day = date.format(new Date(row[times[kind]]));
        return day >= from && day <= through;
      })]));
    }
    if (resource === "pnl" && Object.hasOwn(data.pnl, params.get("period")))
      return data.pnl[params.get("period")];
    throw Error("This view is outside the sample.");
  }

  return { api };
})();

(function consoleApp(preview) {
  "use strict";
  const pages = [
    "Overview",
    "Feature Inspector",
    "Trading Ledger",
    "Profit & Loss",
    "Health",
  ];
  const periods = [
    "Since Inception",
    "Last Year",
    "Last 6 Months",
    "Last 3 Months",
    "Last Week",
    "Last Day",
  ];
  const zone = "America/Los_Angeles",
    $ = (id) => document.getElementById(id);
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const tm = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const timeOfDay = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const clock = (n) => (n ? tm.format(new Date(n * 1000)) + " PT" : "—");
  const today = formatter.format(new Date());
  const detailStorage = "trends.openRecordDetails";
  function loadOpenDetails() {
    try {
      return new Set(JSON.parse(sessionStorage.getItem(detailStorage) || "[]"));
    } catch {
      return new Set();
    }
  }
  const state = {
    page: pages[0],
    period: periods[3],
    channel: "2",
    raw: false,
    selected: new Set(),
    from: today,
    to: today,
    focus: null,
    hover: null,
    filter: "",
    openDetails: loadOpenDetails(),
    ledger: null,
    pnl: null,
    chart: null,
    s: null,
  };
  let refreshing = false,
    command = false,
    generateRequest = null,
    shutdownState = null,
    renderId = 0,
    initialized = false;
  const esc = (x) =>
    String(x ?? "—").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  function num(n) {
    if (n == null || !Number.isFinite(Number(n))) return "—";
    n = Number(n);
    return Math.abs(n) >= 10000 || (n !== 0 && Math.abs(n) < 0.001)
      ? n.toExponential(3)
      : Number(n.toPrecision(4)).toString();
  }
  const money = (n) =>
    n == null
      ? "—"
      : new Intl.NumberFormat("en-US", {
          style: "currency",
          currency: "USD",
        }).format(n);
  const title = (s) =>
    s.replaceAll("_", " ").replace(/\b\w/g, (c) => c.toUpperCase());
  const panel = (name, body) =>
    `<section class="tc-panel"><h2>${esc(name)}</h2>${body}</section>`;
  const kv = (k, v) =>
    `<div class="tc-kv"><span>${esc(k)}</span><strong>${esc(v)}</strong></div>`;
  const metric = (k, v, note = "") =>
    `<div class="tc-metric"><p class="tc-label">${esc(k)}</p><p class="tc-value">${esc(v)}</p><p class="tc-small">${esc(note)}</p></div>`;
  const radio = (name, val, display, current) =>
    `<label><input type="radio" name="${name}" value="${esc(val)}" ${val === current ? "checked" : ""}> ${esc(display)}</label>`;
  const btn = (act, label, disabled = false, cl = "") =>
    `<button type="button" data-act="${act}" class="${cl}" ${disabled || shutdownState === "accepted" ? "disabled" : ""}>${esc(label)}</button>`;
  function details(obj, record) {
    const key =
      record == null ? null : JSON.stringify([state.s.owner, state.s.mode, record]);
    const attributes = key == null ? "" :
      ` data-record-key="${esc(key)}"${state.openDetails.has(key) ? " open" : ""}`;
    return `<details${attributes}><summary>Record Details</summary><pre>${esc(JSON.stringify(obj, null, 2))}</pre></details>`;
  }
  function rememberDetails() {
    let changed = false;
    for (const detail of $("tc-main").querySelectorAll("details[data-record-key]")) {
      const key = detail.dataset.recordKey;
      if (detail.open === state.openDetails.has(key)) continue;
      if (detail.open) state.openDetails.add(key);
      else state.openDetails.delete(key);
      changed = true;
    }
    if (changed) {
      try {
        sessionStorage.setItem(detailStorage, JSON.stringify([...state.openDetails]));
      } catch {
        // The open state still survives console renders when storage is unavailable.
      }
    }
  }
  function announce(text) {
    $("notice").textContent = text;
  }
  async function api(path, options) {
    if (preview) return preview.api(path, options);
    let r = await fetch("/api/" + path, { cache: "no-store", ...options });
    if (!r.ok) {
      let body = await r.json().catch(() => ({}));
      throw Error(body.error || `${r.status} ${r.statusText}`);
    }
    return r.json();
  }
  function inputRecord() {
    return state.focus?.features
      ? state.focus
      : state.s.inputs || state.chart?.features?.at(-1) || {};
  }
  function features() {
    let obj = inputRecord(),
      groups = obj.branches || {},
      values = (state.raw ? obj.raw : obj.features) || {};
    return `<section class="tc-panel"><div class="tc-heading"><h2>Model Features</h2><div class="tc-actions">${btn("clear", "Clear All")}<div class="tc-form-toggle">${["Normalized", "Raw"].map((n, i) => `<button data-act="${n.toLowerCase()}" aria-pressed="${state.raw === Boolean(i)}">${n}</button>`).join("")}</div></div></div>${
      Object.entries(groups)
        .map(
          ([group, names]) =>
            `<details ${state.open?.has(group) ? "open" : ""} data-group="${esc(group)}"><summary>${esc(title(group))} (${names.length})</summary><div class="feat-list">${names.map((n) => `<label><input type="checkbox" data-feature="${esc(n)}" ${state.selected.has(n) ? "checked" : ""}><span class="tc-code">${esc(n)}</span><output>${esc(num(values[n]))}</output></label>`).join("")}</div></details>`,
        )
        .join("") || "<p>Awaiting the first qualified sample.</p>"
    }</section>`;
  }
  function controls() {
    const s = state.s,
      m = s.manual,
      reset = s.portfolio_reset,
      resetting = ["closing", "replaying"].includes(reset?.state),
      resetStatus = {
        closing: "Waiting for zero exposure",
        replaying: "Replaying two months of P&L history",
        complete: reset ? `Ready · ${reset.observations} historical P&L observations` : "",
        failed: reset?.reason,
      }[reset?.state];
    const operator = (action, label, blocked, style) => btn(action, label, preview || blocked, style);
    const decision =
      kv("Manual Exposure", num(m?.target)) +
      kv("Generated", clock(m?.generated || m?.ts)) +
      kv("Disposition", m?.reason || m?.status);
    return panel(
      "Operator Controls",
      `<div class="tc-controls">
        <div>${decision}</div>
        <div class="tc-control-group" role="group" aria-labelledby="decision-controls">
          <h3 id="decision-controls">Decision</h3>
          <div class="tc-buttons">${operator("generate", "Generate", resetting || s.busy || !s.ready, "tc-primary")}${operator("send", "Send", resetting || !s.preview || s.mode !== "trade" || !s.connected || command)}</div>
        </div>
        <div class="tc-control-group" role="group" aria-labelledby="state-controls">
          <h3 id="state-controls">State</h3>
          <div class="tc-buttons">${operator("mode", s.mode === "trade" ? "Switch to Observe" : "Switch to Trade", resetting && s.mode === "trade")}${operator(s.paused ? "continue" : "pause", s.paused ? "Continue" : "Pause", resetting)}${operator("flatten", "Flatten", s.mode !== "trade" || s.flatten_pending)}${operator("shutdown", "Shutdown")}${operator("reset", "Reset Portfolio", resetting || s.mode !== "trade" || !s.ready || !s.connected || s.flatten_pending)}</div>
          ${resetStatus ? kv("Portfolio Reset", resetStatus) : ""}
        </div>
      </div>${preview ? '<p class="tc-small">Operator controls are disabled in this preview.</p>' : ""}`,
    );
  }
  function lastDecision() {
    const r = state.s.last;
    if (!r)
      return panel(
        "Last Scheduled Decision",
        "<p>No scheduled decision recorded.</p>",
      );
    const t = r.instruction?.trade;
    return panel(
      "Last Scheduled Decision",
      kv(
        "Decision Time",
        clock(r.scheduled ? Date.parse(r.scheduled) / 1000 : r.time || r.ts),
      ) +
        kv("New Target", num(r.target)) +
        kv("Target Change", num(r.target_change)) +
        kv("Change From Filled Exposure", num(r.delta)) +
        kv("Disposition", r.reason || t?.state || r.status) +
        (t ? kv("Net Executed Shares", num(t.net_executed_qty)) : "") +
        details(r, `overview:${r.id}`),
    );
  }
  function history() {
    return `<section class="tc-panel"><div class="tc-heading"><div><h2>Price &amp; Feature History</h2><p class="tc-sub">${esc(state.s.symbol)} · 24-hour prices · 30-minute closes</p></div><div class="choices">${["1", "2", "5"].map((n) => radio("channel", n, n + "d", state.channel)).join("")}</div></div><div id="pricePlot" class="plot-wrap"></div><div id="priceLegend" class="tc-small"></div><p class="tc-caption">Solid trend · dotted ±QD/2 · midnight Pacific rules · market closures omitted</p><hr><section class="tc-input-features"><h2>Input Features</h2><div id="featureLegend" class="tc-feature-values"></div><div id="featurePlot" class="plot-wrap"></div></section></section>`;
  }
  function countdown() {
    const n = state.s?.next;
    if (!n) return "—";
    const now = preview ? state.s.server_time : Date.now() / 1000;
    const d = Math.max(0, Math.ceil(n - now));
    return `${Math.floor(d / 3600)}:${String(Math.floor(d / 60) % 60).padStart(2, "0")}:${String(d % 60).padStart(2, "0")}`;
  }
  function overview() {
    const s = state.s;
    return `<div class="tc-metrics">${metric("Filled Exposure", num(s.exposure), `${money(s.usd)} · ${s.mode === "observe" ? "simulated" : "actual"}`)}${metric("Last Model Target", num(s.target), clock(s.inputs?.time))}<div class="tc-metric"><div class="tc-label">Next Decision</div><div class="tc-value" id="countdown">${countdown()}</div><div class="tc-small">${clock(s.next)}</div></div></div><div class="layout"><div class="stack">${history()}${features()}</div><aside class="stack">${controls()}${lastDecision()}${panel("Position", kv("Market Value", money(s.usd)) + kv("Sizing Basis", money(s.notional)) + kv("Symbol Cap", money(s.cap)) + kv("Pending Buy / Sell", s.pending?.join(" / ")) + kv("As Of", s.book_time ? clock(Date.parse(s.book_time) / 1000) : clock(s.inputs?.time)))}</aside></div>`;
  }
  function featurePage() {
    let choices = (state.decisions || []).map(
      (r) =>
        `<option value="${esc(r.id)}" ${r.id === state.focus?.id ? "selected" : ""}>${esc(clock(r.ts) + " · " + r.origin + " · " + r.status)}</option>`,
    );
    return `<label class="tc-select">Decision<select id="pick"><option value="">Latest Qualified Decision</option>${choices.join("")}</select></label>${history()}${features()}${state.focus ? details(state.focus, `inspector:${state.focus.id}`) : ""}`;
  }
  const ledgerLayouts = {
    trades: {
      id: "instruction_id",
      columns: ["received_at_utc", "instruction_id", "symbol", "kind", "fraction", "state", "net_executed_qty"],
    },
    orders: {
      id: "order_id",
      columns: ["updated_at_utc", "order_id", "instruction_id", "side", "qty",
        "order_type", "limit_price", "time_in_force", "state"],
    },
    executions: {
      id: "execution_id",
      columns: ["executed_at_utc", "execution_id", "instruction_id", "child_order_id",
        "side", "qty", "price", "bid", "ask", "fee_usd", "effective"],
    },
  };
  const ledgerHeadings = {
    updated_at_utc: "Updated At",
    executed_at_utc: "Executed At",
    child_order_id: "Order Id",
    time_in_force: "Time in Force",
    fee_usd: "Fees",
  };
  function ledgerValue(record, column) {
    if (column === "bid" || column === "ask") {
      return (record.spread ?? record.quote)?.[column] ?? record[column];
    }
    if (column === "child_order_id") return record.child_order_id ?? record.order_id;
    return column.endsWith("_utc") ? clock(Date.parse(record[column]) / 1000) : record[column];
  }
  function ledger() {
    const all = state.ledger || {},
      filter = state.filter.toLowerCase();
    const body = Object.entries(all).map(([kind, items]) => {
      const { id, columns } = ledgerLayouts[kind];
      const rows = items.filter(
        (r) => !filter || JSON.stringify(r).toLowerCase().includes(filter),
      );
      if (!rows.length) return panel(title(kind), "<p>No matching records in this range.</p>");
      const headers = columns.map((k) => `<th>${esc(ledgerHeadings[k] ?? title(k))}</th>`).join("");
      const bodyRows = rows.map((row) => {
        const cells = columns.map((k) => `<td>${esc(ledgerValue(row, k))}</td>`).join("");
        const record = row[id] == null ? null : `ledger:${kind}:${row[id]}`;
        return `<tr>${cells}<td>${details(row, record)}</td></tr>`;
      }).join("");
      return panel(
        title(kind),
        `<div class="tc-tablewrap"><table class="tc-ledger-table"><thead><tr>${headers}<th>Details</th></tr></thead><tbody>${bodyRows}</tbody></table></div>`,
      );
    });
    return `<div class="tc-row"><fieldset class="tc-date-range"><legend>Date Range</legend><label>From<input type="date" id="from" value="${esc(state.from)}"></label><label>Through<input type="date" id="to" value="${esc(state.to)}"></label></fieldset><label class="tc-select">Filter Records<input id="filter" type="search" value="${esc(state.filter)}"></label></div>${body.join("")}`;
  }
  function pnl() {
    let p = state.pnl || {};
    const disclosure = preview && p.illustrative
      ? '<p class="tc-preview-banner">Simulated P&amp;L for demonstration</p>'
      : "";
    const rows = [
      ["Max Gain", money(p.gain), clock(p.gain_at)],
      ["Max Loss", money(p.loss), clock(p.loss_at)],
      ["Current P&L", money(p.current), clock(p.as_of)],
      [
        "Spread Costs",
        money(p.spread),
        p.excluded == null ? "—" : p.excluded + " fills without quote evidence",
      ],
      ["Opening Balance", money(p.baseline), clock(p.start)],
      [
        "Coverage",
        p.coverage || p.reconciliation?.status || "Local observations",
        "",
      ],
    ];
    const table =
      "<table><thead><tr><th>Statistic</th><th>Value</th><th>Observation</th></tr></thead><tbody>" +
      rows
        .map(
          ([k, v, t]) =>
            `<tr><th scope="row">${esc(k)}</th><td>${esc(v)}</td><td>${esc(t)}</td></tr>`,
        )
        .join("") +
      "</tbody></table>";
    return `${disclosure}<div class="tc-metrics">${metric("Current Net P&L", money(p.current))}${metric("Realized P&L", money(p.realized))}${metric("Unrealized P&L", money(p.unrealized), clock(p.as_of))}</div><div class="tc-periods">${periods.map((x) => radio("period", x, x, state.period)).join("")}</div>${panel("Cumulative P&L", '<div class="legend">Net · Realized · Unrealized</div><div id="pnlPlot"></div>')}${panel("P&L Statistics", table)}`;
  }
  function health() {
    let s = state.s;
    return `<div class="layout"><div class="stack">${panel("Market Data", kv("Subscription", s.quote.connected ? "Connected" : "Disconnected") + kv("Quote", s.quote.fresh ? "Fresh" : "Stale") + details(s.quote, "health:quotes"))}${panel("Monthly RV Models", kv("Effective Month", s.rv.month) + kv("State", s.rv.state) + details(s.rv, "health:rv"))}${panel("Engine Supervision", kv("Owner", s.owner) + kv("Connection", s.mode === "observe" ? "Disabled in Observe Mode" : s.connected ? "Reconciled" : "Pending") + kv("Last Heartbeat", clock(s.heartbeat)) + kv("Grace Remaining", s.heartbeat_remaining == null ? "—" : Math.ceil(s.heartbeat_remaining) + " s") + details(s.guards, "health:engine"))}</div><div class="stack">${controls()}${panel(
      "Incidents",
      Object.entries(s.errors)
        .map(([k, v]) => kv(title(k), v.message))
        .join("") || "<p>No active incidents.</p>",
    )}${panel("Accounting Reconciliation", details(s.reconciliation || {}, "health:reconciliation"))}</div></div>`;
  }
  function render() {
    if (!state.s) return;
    rememberDetails();
    let s = state.s;
    const stopping = shutdownState === "accepted";
    let old = document.querySelectorAll("details[data-group]");
    if (old.length)
      state.open = new Set(
        [...old].filter((e) => e.open).map((e) => e.dataset.group),
      );
    $("mode").innerHTML =
      `<span class="tc-pill ${s.mode === "observe" ? "observe" : ""}">${s.mode === "observe" ? "Observe" : "Trade"} Mode</span>`;
    $("nav").innerHTML = pages
      .map(
        (p) =>
          `<button data-page="${esc(p)}" ${stopping ? "disabled" : ""} ${p === state.page ? 'aria-current="page"' : ""}>${esc(p)}</button>`,
      )
      .join("");
    $("release").textContent = [
      s.deployment,
      s.symbol,
      s.device.toUpperCase(),
    ].join(" · ");
    let view = [overview, featurePage, ledger, pnl, health][
      pages.indexOf(state.page)
    ];
    const status = preview ? `Snapshot ${clock(s.server_time)}` : stopping ? "Shutting down" : s.paused ? "Paused" : s.ready ? "Running" : "Warming";
    const feed = preview ? (s.captured ? "Captured Feed" : "Sample Feed") : `Feed ${s.quote.fresh ? "Live" : "Stale"}`;
    $("tc-main").innerHTML =
      `<div class="tc-titlebar"><div><h1>${esc(state.page)}</h1><p class="tc-sub">${esc(s.owner)} · ${esc(s.symbol)} · ${esc(status)}</p></div>${stopping ? "" : `<div class="tc-badges"><span class="tc-pill ${s.quote.fresh ? "" : "amber"}">${esc(feed)}</span></div>`}</div>${view()}`;
    draw();
  }
  const colors = [1, 2, 3, 4, 5, 6, 7].map((i) => `var(--l${i})`);
  function axisTicks(min, max) {
    if (min === max) {
      const pad = Math.abs(min) * 0.01 || 0.001;
      min -= pad;
      max += pad;
    }
    const desired = (max - min) / 3;
    const unit = 10 ** Math.floor(Math.log10(desired));
    const multiple = [1, 2, 5, 10].find((n) => n * unit >= desired) ?? 10;
    const step = multiple * unit;
    const originUnit = multiple === 2 ? unit : step;
    const first = Math.floor(min / originUnit) * originUnit;
    const count = Math.ceil((max - first) / step);
    const ticks = Array.from({ length: count + 1 }, (_, i) => first + i * step);
    const decimals = Math.max(0, -Math.floor(Math.log10(originUnit) + 1e-9));
    const format = new Intl.NumberFormat("en-US", {
      maximumFractionDigits: Math.min(decimals, 15),
    });
    return { ticks, label: (v) => (decimals > 15 ? v.toExponential(2) : format.format(v || 0)) };
  }
  function graph(id, series, timeGrid, { positions = timeGrid, showMidnight = false, hover } = {}) {
    const host = $(id);
    if (!host) return;
    const w = Math.max(1, Math.floor(host.clientWidth)),
      h = 190,
      L = 57,
      R = 12,
      T = hover ? 24 : 10,
      B = 24;
    let vals = series.flatMap((s) => s.v).filter(Number.isFinite);
    if (!vals.length || !timeGrid.length) {
      host.innerHTML = '<p class="tc-small">No observations in this range.</p>';
      host.onpointermove = null;
      return;
    }
    const { ticks, label } = axisTicks(Math.min(...vals), Math.max(...vals));
    const min = ticks[0], max = ticks.at(-1);
    const x = (i) =>
        L +
        ((positions[i] - positions[0]) / (positions.at(-1) - positions[0] || 1)) *
          (w - L - R),
      y = (v) => T + ((max - v) / (max - min)) * (h - T - B);
    let shapes = [];
    for (const value of ticks) {
      shapes.push(
        `<line class="tc-gridline" x1="${L}" x2="${w - R}" y1="${y(value)}" y2="${y(value)}"/><text class="tc-tick" x="${L - 5}" y="${y(value) + 3}" text-anchor="end">${esc(label(value))}</text>`,
      );
    }
    if (showMidnight) {
      for (let i = 1; i < timeGrid.length; i++) {
        const date = new Date(timeGrid[i] * 1000);
        if (timeOfDay.format(date) !== "00:00") continue;
        shapes.push(
          `<line class="tc-midnight" x1="${x(i)}" x2="${x(i)}" y1="${T}" y2="${h - B}"/><text x="${x(i) + 2}" y="${h - 5}">${formatter.format(date).slice(5)}</text>`,
        );
      }
    } else {
      shapes.push(
        `<text x="${L}" y="${h - 5}">${esc(clock(timeGrid[0]))}</text><text text-anchor="end" x="${w - R}" y="${h - 5}">${esc(clock(timeGrid.at(-1)))}</text>`,
      );
    }
    for (const s of series) {
      let path = "",
        gap = true;
      for (let i = 0; i < s.v.length; i++) {
        const value = s.v[i];
        if (!Number.isFinite(value)) {
          gap = true;
          continue;
        }
        path += `${gap ? "M" : "L"}${x(i).toFixed(1)},${y(value).toFixed(1)} `;
        gap = false;
      }
      shapes.push(
        `<path fill="none" stroke="${s.c}" stroke-width="${s.dot ? 1.4 : 1.8}" ${s.dot ? 'stroke-dasharray="2 4"' : ""} d="${path}"/>`,
      );
    }
    if (hover) {
      shapes.push(
        `<line class="tc-cursor" visibility="hidden" y1="${T}" y2="${h - B}"/>`,
        `<text class="tc-cursor-date" text-anchor="middle" y="${T - 7}" visibility="hidden"></text>`,
      );
    }
    const graphLabels = { pricePlot: "Price history", featurePlot: "Input feature history", pnlPlot: "Cumulative profit and loss" };
    host.innerHTML = `<svg role="img" aria-label="${graphLabels[id]}" class="tc-plot" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">${shapes.join("")}</svg>`;
    if (hover) {
      const svg = host.firstElementChild;
      const line = svg.querySelector(".tc-cursor");
      const date = svg.querySelector(".tc-cursor-date");
      host.onpointermove = (ev) => {
        const rect = svg.getBoundingClientRect();
        const px = (ev.clientX - rect.left) * w / rect.width;
        let lo = 0, hi = timeGrid.length - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (px > (x(mid) + x(mid + 1)) / 2) lo = mid + 1;
          else hi = mid;
        }
        hover(lo);
      };
      return (i) => {
        const px = x(i);
        line.setAttribute("x1", px);
        line.setAttribute("x2", px);
        line.setAttribute("visibility", "visible");
        date.textContent = clock(timeGrid[i]);
        const half = date.getComputedTextLength() / 2 + 3;
        date.setAttribute("x", Math.max(half, Math.min(w - half, px)));
        date.setAttribute("visibility", "visible");
      };
    }
  }
  function draw() {
    if ($("pnlPlot")) {
      let pts = state.pnl?.points || [];
      graph(
        "pnlPlot",
        ["value", "realized", "unrealized"].map((k, i) => ({
          c: colors[i],
          v: pts.map((p) => p[k]),
        })),
        pts.map((p) => p.ts),
      );
      return;
    }
    if (!$("pricePlot") || !state.chart) return;
    const prices = state.chart.prices || [],
      grid = prices.filter((p) => !state.focus || p.t <= state.focus.time);
    const ts = grid.map((p) => p.t),
      fit = state.chart.channels?.[state.channel];
    const source = state.chart.features || [],
      selected = [...state.selected],
      series = selected.map((name, i) => ({
        name,
        c: colors[i % colors.length],
        v: [],
      }));
    let pos = 0;
    const seen = {};
    for (const t of ts) {
      while (pos < source.length && source[pos].t <= t) {
        let row = source[pos++];
        for (let [k, v] of Object.entries(
          (state.raw ? row.raw : row.features) || {},
        ))
          seen[k] = v;
      }
      for (const s of series) {
        s.v.push(seen[s.name] ?? null);
      }
    }
    let shown = null;
    function inspect(i) {
      if (!grid[i] || shown === i) return;
      shown = i;
      $("priceLegend").textContent =
        `Close ${money(grid[i].p)}` +
        (grid[i].source && grid[i].source !== ts[i] ? ` · Source ${clock(grid[i].source)}` : "");
      $("featureLegend").innerHTML =
        series
          .map(
            (s) =>
              `<div class="tc-feature-value"><b style="--feature-color:${s.c}">${esc(s.name)}</b><output>${esc(num(s.v[i]))}</output></div>`,
          )
          .join("") || '<p class="tc-small">Select features in Model Features.</p>';
      for (const show of cursors) show?.(i);
    }
    function hover(i) {
      state.hover = ts[i];
      inspect(i);
    }
    let lines = [{ c: colors[0], v: grid.map((p) => p.p) }];
    if (fit) {
      const center = grid.map((p) => {
        const diff = p.coord - fit.coord;
        return Number.isFinite(diff) &&
          diff <= 0 &&
          diff >= -Number(state.channel) * 86400
          ? fit.center + (fit.slope * diff) / fit.step
          : null;
      });
      for (let offset of [0, -0.5, 0.5])
        lines.push({
          c: colors[2],
          dot: !!offset,
          v: center.map((n) => (n === null ? null : n + fit.qd * offset)),
        });
    }
    const axis = { positions: grid.map((p) => p.coord), showMidnight: true, hover };
    const cursors = [graph("pricePlot", lines, ts, axis), graph("featurePlot", series, ts, axis)];
    inspect(ts.includes(state.hover) ? ts.indexOf(state.hover) : ts.length - 1);
  }
  async function refresh(force = false) {
    if (
      shutdownState || refreshing ||
      (!force && document.activeElement?.matches("input,select"))
    )
      return;
    refreshing = true;
    let id = ++renderId;
    try {
      let s = await api("status");
      if (shutdownState) return;
      if (preview && !state.s) state.from = state.to = formatter.format(new Date(s.server_time * 1000));
      if (generateRequest && s.mode !== generateRequest.mode) {
        generateRequest = null;
      } else if (generateRequest && s.manual?.id === generateRequest.id) {
        generateRequest = null;
        announce(
          s.manual.status === "preview"
            ? "Decision generated."
            : s.manual.reason || `Decision ${title(s.manual.status)}.`,
        );
      }
      if (state.s?.mode && state.s.mode !== s.mode) {
        state.focus = null;
        state.hover = null;
        state.chart = null;
        state.selected.clear();
        initialized = false;
      }
      state.s = s;
      if (state.page === pages[0] || state.page === pages[1]) {
        if (state.page === pages[1]) state.decisions = await api("decisions");
        state.chart = await api(
          "history" +
            (state.focus
              ? "?decision=" + encodeURIComponent(state.focus.id)
              : ""),
        );
        let obj = inputRecord();
        if (!initialized && obj.features) {
          state.selected = new Set(Object.keys(obj.features).slice(0, 2));
          if (preview) state.open = new Set(Object.keys(obj.branches || {}).slice(0, 1));
          initialized = true;
        }
      }
      if (state.page === pages[2]) {
        if (!state.from || !state.to || state.from > state.to)
          throw Error(
            "Choose an inclusive date range with From on or before Through.",
          );
        state.ledger = await api(`ledger?from=${state.from}&to=${state.to}`);
      }
      if (state.page === pages[3])
        state.pnl = await api("pnl?period=" + encodeURIComponent(state.period));
      if (!shutdownState && id === renderId) render();
    } catch (e) {
      if (!shutdownState) announce(e.message);
    } finally {
      refreshing = false;
    }
  }
  document.addEventListener("click", async (e) => {
    let b = e.target.closest("button");
    if (!b || shutdownState) return;
    if (b.dataset.page) {
      state.page = b.dataset.page;
      state.focus = null;
      state.hover = null;
      render();
      await refresh(true);
      return;
    }
    let act = b.dataset.act;
    if (!act) return;
    if (act === "clear") {
      state.selected.clear();
      render();
      return;
    }
    if (["normalized", "raw"].includes(act)) {
      state.raw = act === "raw";
      render();
      return;
    }
    if (preview || command) return;
    if (act === "reset" && !window.confirm(
      "Send a zero exposure target, then replay two months of historical P&L. Scheduled trading will stay paused until you select Continue."
    )) return;
    command = true;
    b.disabled = true;
    if (act === "shutdown") {
      shutdownState = "pending";
      announce("Sending shutdown request…");
    }
    try {
      let body = { request_id: crypto.randomUUID() };
      const mode = state.s.mode;
      if (act === "mode")
        body.mode = mode === "observe" ? "trade" : "observe";
      if (act === "send") body.preview = state.s.preview;
      let result = await api("control/" + act, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Trends-CSRF": state.s.csrf,
        },
        body: JSON.stringify(body),
      });
      if (act === "shutdown") {
        if (!result?.ok) throw Error("The agent did not acknowledge shutdown.");
        shutdownState = "accepted";
        announce("Shutdown accepted. The agent is stopping.");
        render();
        return;
      }
      if (act === "generate") generateRequest = { id: result.id, mode };
      announce(
        act === "generate"
          ? "Generating a decision…"
          : `${title(act)} accepted.`,
      );
      await refresh(true);
    } catch (err) {
      if (shutdownState !== "accepted")
        announce(act === "shutdown" ? `Shutdown could not be confirmed. ${err.message}` : err.message);
    } finally {
      if (shutdownState === "pending") shutdownState = null;
      command = false;
      b.disabled = shutdownState === "accepted";
    }
  });
  document.addEventListener("change", async (e) => {
    if (shutdownState) return;
    const el = e.target;
    if (el.dataset.feature) {
      el.checked
        ? state.selected.add(el.dataset.feature)
        : state.selected.delete(el.dataset.feature);
      render();
      return;
    }
    if (el.name === "channel") {
      state.channel = el.value;
      draw();
      return;
    }
    if (el.name === "period") {
      state.period = el.value;
    }
    if (el.id === "from" || el.id === "to") state[el.id] = el.value;
    if (el.id === "filter") state.filter = el.value;
    if (el.id === "pick") {
      state.hover = null;
      state.focus = el.value
        ? await api("decisions/" + encodeURIComponent(el.value))
        : null;
    }
    await refresh(true);
  });
  window.addEventListener("resize", draw);
  window.addEventListener("pagehide", rememberDetails);
  if (!preview) {
    setInterval(() => {
      if (!shutdownState && $("countdown")) $("countdown").textContent = countdown();
    }, 1000);
    setInterval(() => refresh(), 5000);
  }
  refresh(true);
})(typeof trendsConsolePreview === "undefined" ? null : trendsConsolePreview);
