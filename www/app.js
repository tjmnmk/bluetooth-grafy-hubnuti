"use strict";

const DAY = 86400;
const TREND_DAYS = 7;
const REFRESH_MS = 60_000;
const SVG_NS = "http://www.w3.org/2000/svg";
const MARGIN = { left: 40, right: 12, top: 8, bottom: 24 };

const fmt = {
  kg: new Intl.NumberFormat("cs-CZ", { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
  int: new Intl.NumberFormat("cs-CZ", { maximumFractionDigits: 0 }),
  km: new Intl.NumberFormat("cs-CZ", { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
  dayMonth: new Intl.DateTimeFormat("cs-CZ", { day: "numeric", month: "numeric" }),
  date: new Intl.DateTimeFormat("cs-CZ", { weekday: "short", day: "numeric", month: "numeric", year: "numeric" }),
  dateTime: new Intl.DateTimeFormat("cs-CZ", {
    weekday: "short", day: "numeric", month: "numeric", hour: "numeric", minute: "2-digit",
  }),
  monthYear: new Intl.DateTimeFormat("cs-CZ", { month: "short", year: "2-digit" }),
};

const $ = (id) => document.getElementById(id);
const tooltip = $("tooltip");
const state = { data: null, days: Number(localStorage.getItem("days") ?? 30) };

// --- čas ------------------------------------------------------------------

const toDate = (ts) => new Date(ts * 1000);
const fromDate = (d) => d.getTime() / 1000;

function startOfDay(ts) {
  const d = toDate(ts);
  d.setHours(0, 0, 0, 0);
  return fromDate(d);
}

function startOfWeek(ts) {
  const d = toDate(startOfDay(ts));
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return fromDate(d);
}

function addDays(ts, n) {
  const d = toDate(ts);
  d.setDate(d.getDate() + n);
  return fromDate(d);
}

function fmtDuration(s) {
  if (s < 60) return `${s} s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h} h ${String(m).padStart(2, "0")} min` : `${m} min`;
}

const fmtKm = (m) => `${fmt.km.format(m / 1000)} km`;

// --- data -----------------------------------------------------------------

/** Ke každému vážení přidá průměr vážení za posledních 7 dní (včetně něj). */
function withTrend(weights) {
  const out = [];
  let lo = 0;
  let sum = 0;
  for (let i = 0; i < weights.length; i++) {
    const [ts, kg] = weights[i];
    sum += kg;
    while (weights[lo][0] <= ts - TREND_DAYS * DAY) {
      sum -= weights[lo][1];
      lo++;
    }
    out.push({ ts, kg, avg: sum / (i - lo + 1) });
  }
  return out;
}

function buildBuckets(sessions, from, to, weekly) {
  const keyOf = weekly ? startOfWeek : startOfDay;
  const step = weekly ? 7 : 1;
  const map = new Map();
  for (let t = keyOf(from); t <= to; t = addDays(t, step)) {
    map.set(t, { start: t, kcal: 0, count: 0, elapsed: 0, distance: 0 });
  }
  for (const s of sessions) {
    const b = map.get(keyOf(s.start));
    if (!b) continue;
    b.kcal += s.kcal;
    b.count += 1;
    b.elapsed += s.elapsed;
    b.distance += s.distance;
  }
  return [...map.values()];
}

function currentRange() {
  const now = Date.now() / 1000;
  if (state.days) return { from: startOfDay(addDays(now, -(state.days - 1))), to: now };
  const d = state.data;
  const firsts = [d.weights[0]?.[0], d.sessions[0]?.start].filter((v) => v != null);
  return { from: startOfDay(firsts.length ? Math.min(...firsts) : now), to: now };
}

// --- dlaždice -------------------------------------------------------------

function setValue(el, num, unit) {
  el.textContent = num;
  const small = document.createElement("small");
  small.textContent = unit;
  el.append(small);
}

function renderWeightTile(weights) {
  const value = $("weight-value");
  const delta = $("weight-delta");
  const meta = $("weight-meta");
  delta.className = "tile-delta";
  delta.textContent = "";
  meta.textContent = "";
  if (!weights.length) {
    value.textContent = "–";
    return;
  }
  const [ts, kg] = weights.at(-1);
  setValue(value, fmt.kg.format(kg), "kg");
  meta.textContent = fmt.dateTime.format(toDate(ts));

  const prev = weights.slice(0, -1).filter(([t]) => t >= ts - TREND_DAYS * DAY);
  if (!prev.length) {
    delta.textContent = "Žádné vážení za předchozích 7 dní";
    return;
  }
  const ref = prev.reduce((s, [, k]) => s + k, 0) / prev.length;
  const diff = kg - ref;
  const abs = fmt.kg.format(Math.abs(diff));
  if (Math.abs(diff) < 0.05) {
    delta.textContent = "→ stejně jako průměr 7 dní";
  } else if (diff < 0) {
    delta.classList.add("delta-down");
    delta.textContent = `↓ ${abs} kg pod průměrem 7 dní`;
  } else {
    delta.classList.add("delta-up");
    delta.textContent = `↑ ${abs} kg nad průměrem 7 dní`;
  }
}

function renderSessionTile(sessions) {
  const last = sessions.at(-1);
  if (!last) {
    $("kcal-value").textContent = "–";
    $("kcal-detail").textContent = "";
    $("kcal-meta").textContent = "";
    return;
  }
  setValue($("kcal-value"), fmt.int.format(last.kcal), "kcal");
  const parts = [fmtDuration(last.elapsed), fmtKm(last.distance)];
  if (last.steps != null) parts.push(`${fmt.int.format(last.steps)} kroků`);
  $("kcal-detail").textContent = parts.join(" · ");

  let meta = fmt.dateTime.format(toDate(last.start));
  const today = startOfDay(Date.now() / 1000);
  const todays = sessions.filter((s) => s.start >= today);
  if (todays.length > 1) {
    meta += ` · dnes celkem ${fmt.int.format(todays.reduce((s, x) => s + x.kcal, 0))} kcal`;
  }
  $("kcal-meta").textContent = meta;
}

// --- tabulky --------------------------------------------------------------

function renderTable(container, headers, rows, emptyText = "Žádná data.") {
  if (!rows.length) {
    const p = document.createElement("p");
    p.className = "empty";
    p.textContent = emptyText;
    container.replaceChildren(p);
    return;
  }
  const table = document.createElement("table");
  const head = table.createTHead().insertRow();
  for (const h of headers) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = h;
    head.append(th);
  }
  const body = table.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    for (const cell of row) tr.insertCell().textContent = cell;
  }
  container.replaceChildren(table);
}

// --- grafy: společné ------------------------------------------------------

function svg(tag, attrs, parent) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (parent) parent.append(el);
  return el;
}

function prepareChart(container, label, emptyText, hasData) {
  container.replaceChildren();
  if (!hasData) {
    const p = document.createElement("p");
    p.className = "empty";
    p.textContent = emptyText;
    container.append(p);
    return null;
  }
  const w = container.clientWidth;
  const h = container.clientHeight;
  const root = svg("svg", { viewBox: `0 0 ${w} ${h}`, role: "img", "aria-label": label }, container);
  return {
    root, w, h,
    plotW: w - MARGIN.left - MARGIN.right,
    plotH: h - MARGIN.top - MARGIN.bottom,
  };
}

function niceStep(range, count) {
  const raw = range / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  return step * mag;
}

function linearTicks(min, max, count) {
  if (max - min < 1e-9) {
    min -= 1;
    max += 1;
  }
  const step = niceStep(max - min, count);
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Number(v.toFixed(6)));
  return { lo, hi, step, ticks };
}

function drawYAxis(c, y, sy, format) {
  const g = svg("g", { class: "grid" }, c.root);
  for (const v of y.ticks) {
    const py = sy(v);
    svg("line", { x1: MARGIN.left, x2: c.w - MARGIN.right, y1: py, y2: py }, g);
    const t = svg("text", { class: "tick", x: MARGIN.left - 6, y: py + 4, "text-anchor": "end" }, c.root);
    t.textContent = format(v);
  }
}

function drawXLabel(c, x, label) {
  let anchor = "middle";
  if (x > c.w - MARGIN.right - 24) anchor = "end";
  const t = svg("text", { class: "tick", x, y: c.h - 6, "text-anchor": anchor }, c.root);
  t.textContent = label;
}

function timeTicks(t0, t1, plotW) {
  const maxTicks = Math.max(2, Math.floor(plotW / 70));
  const spanDays = (t1 - t0) / DAY;
  const ticks = [];
  const dayStep = [1, 2, 3, 7, 14].find((s) => spanDays / s <= maxTicks);
  if (dayStep) {
    let t = dayStep >= 7 ? startOfWeek(t0) : startOfDay(t0);
    while (t < t0) t = addDays(t, dayStep);
    for (; t <= t1; t = addDays(t, dayStep)) ticks.push({ t, label: fmt.dayMonth.format(toDate(t)) });
    return ticks;
  }
  const monthStep = [1, 2, 3, 6, 12].find((s) => spanDays / (s * 30.44) <= maxTicks) ?? 24;
  const d = toDate(startOfDay(t0));
  d.setDate(1);
  d.setMonth(d.getMonth() + 1);
  while (d.getMonth() % Math.min(monthStep, 12)) d.setMonth(d.getMonth() + 1);
  for (; fromDate(d) <= t1; d.setMonth(d.getMonth() + monthStep)) {
    ticks.push({ t: fromDate(d), label: fmt.monthYear.format(d) });
  }
  return ticks;
}

/** Hover/tap: najde nejbližší bod podle x a zavolá onActive(index, event) / onActive(null). */
function bindHover(c, xs, onActive) {
  const overlay = svg("rect", {
    x: MARGIN.left, y: MARGIN.top, width: c.plotW, height: c.plotH, fill: "transparent",
  }, c.root);
  const handle = (evt) => {
    const box = c.root.getBoundingClientRect();
    const px = (evt.clientX - box.left) * (c.w / box.width);
    let best = 0;
    for (let i = 1; i < xs.length; i++) {
      if (Math.abs(xs[i] - px) < Math.abs(xs[best] - px)) best = i;
    }
    onActive(best, evt);
  };
  overlay.addEventListener("pointermove", handle);
  overlay.addEventListener("pointerdown", handle);
  overlay.addEventListener("pointerleave", (evt) => {
    if (evt.pointerType === "mouse") onActive(null);
  });
}

function showTooltip(evt, title, lines) {
  const strong = document.createElement("strong");
  strong.textContent = title;
  tooltip.replaceChildren(strong);
  for (const line of lines) {
    const div = document.createElement("div");
    div.textContent = line;
    tooltip.append(div);
  }
  tooltip.hidden = false;
  const r = tooltip.getBoundingClientRect();
  let x = evt.clientX + 12;
  let y = evt.clientY - r.height - 12;
  if (x + r.width > window.innerWidth - 8) x = evt.clientX - r.width - 12;
  if (y < 8) y = evt.clientY + 16;
  tooltip.style.left = `${Math.max(8, x)}px`;
  tooltip.style.top = `${y}px`;
}

function hideTooltip() {
  tooltip.hidden = true;
}

// --- graf hmotnosti -------------------------------------------------------

function renderWeightChart(points, t0, t1) {
  const c = prepareChart($("weight-chart"), "Graf hmotnosti", "V tomto období žádné vážení.",
    points.length > 0);
  if (!c) return;

  const vals = points.flatMap((p) => [p.kg, p.avg]);
  const y = linearTicks(Math.min(...vals) - 0.3, Math.max(...vals) + 0.3, 4);
  const sx = (ts) => MARGIN.left + ((ts - t0) / (t1 - t0)) * c.plotW;
  const sy = (v) => MARGIN.top + c.plotH - ((v - y.lo) / (y.hi - y.lo)) * c.plotH;

  drawYAxis(c, y, sy, (v) => (y.step < 1 ? fmt.kg : fmt.int).format(v));
  for (const { t, label } of timeTicks(t0, t1, c.plotW)) drawXLabel(c, sx(t), label);
  const bottom = MARGIN.top + c.plotH;
  svg("line", { class: "baseline", x1: MARGIN.left, x2: c.w - MARGIN.right, y1: bottom, y2: bottom }, c.root);

  const cross = svg("line", { class: "crosshair", y1: MARGIN.top, y2: bottom, visibility: "hidden" }, c.root);
  if (points.length > 1) {
    const d = points.map((p, i) => `${i ? "L" : "M"}${sx(p.ts).toFixed(1)},${sy(p.avg).toFixed(1)}`).join("");
    svg("path", { class: "trend", d }, c.root);
  }
  const dots = points.map((p) => svg("circle", { class: "dot", cx: sx(p.ts), cy: sy(p.kg), r: 4 }, c.root));

  let active = null;
  bindHover(c, points.map((p) => sx(p.ts)), (i, evt) => {
    if (active !== null) dots[active].classList.remove("active");
    active = i;
    if (i === null) {
      cross.setAttribute("visibility", "hidden");
      hideTooltip();
      return;
    }
    const p = points[i];
    dots[i].classList.add("active");
    cross.setAttribute("x1", sx(p.ts));
    cross.setAttribute("x2", sx(p.ts));
    cross.setAttribute("visibility", "visible");
    showTooltip(evt, fmt.dateTime.format(toDate(p.ts)), [
      `${fmt.kg.format(p.kg)} kg`,
      `průměr 7 dní ${fmt.kg.format(p.avg)} kg`,
    ]);
  });
}

// --- graf kalorií ---------------------------------------------------------

function barPath(x, base, w, h, r) {
  r = Math.min(r, w / 2, h);
  const top = base - h;
  return `M${x},${base}V${top + r}A${r},${r} 0 0 1 ${x + r},${top}`
    + `H${x + w - r}A${r},${r} 0 0 1 ${x + w},${top + r}V${base}Z`;
}

function bucketTitle(b, weekly) {
  if (!weekly) return fmt.date.format(toDate(b.start));
  return `Týden ${fmt.dayMonth.format(toDate(b.start))} – ${fmt.dayMonth.format(toDate(addDays(b.start, 6)))}`;
}

function bucketSummary(b) {
  if (!b.count) return ["bez tréninku"];
  return [
    `${fmt.int.format(b.kcal)} kcal`,
    `${b.count}× · ${fmtDuration(b.elapsed)} · ${fmtKm(b.distance)}`,
  ];
}

function renderKcalChart(buckets, weekly) {
  const c = prepareChart($("kcal-chart"), "Graf spálených kalorií", "V tomto období žádný trénink.",
    buckets.some((b) => b.count > 0));
  if (!c) return;

  const y = linearTicks(0, Math.max(...buckets.map((b) => b.kcal)), 4);
  const band = c.plotW / buckets.length;
  const barW = Math.max(1, Math.min(24, band - 2));
  const cx = (i) => MARGIN.left + band * (i + 0.5);
  const sy = (v) => MARGIN.top + c.plotH - (v / y.hi) * c.plotH;
  const base = sy(0);

  drawYAxis(c, y, sy, (v) => fmt.int.format(v));
  const every = Math.max(1, Math.ceil(56 / band));
  buckets.forEach((b, i) => {
    if ((buckets.length - 1 - i) % every === 0) drawXLabel(c, cx(i), fmt.dayMonth.format(toDate(b.start)));
  });

  const bars = buckets.map((b, i) => {
    if (b.kcal <= 0) return null;
    return svg("path", { class: "bar", d: barPath(cx(i) - barW / 2, base, barW, base - sy(b.kcal), 4) }, c.root);
  });
  svg("line", { class: "baseline", x1: MARGIN.left, x2: c.w - MARGIN.right, y1: base, y2: base }, c.root);

  let active = null;
  bindHover(c, buckets.map((_, i) => cx(i)), (i, evt) => {
    bars[active]?.classList.remove("active");
    active = i;
    if (i === null) {
      hideTooltip();
      return;
    }
    bars[i]?.classList.add("active");
    showTooltip(evt, bucketTitle(buckets[i], weekly), bucketSummary(buckets[i]));
  });
}

// --- vykreslení -----------------------------------------------------------

function renderCharts() {
  const d = state.data;
  if (!d) return;
  hideTooltip();
  const { from, to } = currentRange();

  const points = withTrend(d.weights).filter((p) => p.ts >= from);
  renderWeightChart(points, from, to);
  renderTable($("weight-table"), ["Datum", "kg", "Průměr 7 dní"],
    points.slice().reverse().map((p) => [
      fmt.dateTime.format(toDate(p.ts)), fmt.kg.format(p.kg), fmt.kg.format(p.avg),
    ]));

  const weekly = (to - from) / DAY > 45;
  const buckets = buildBuckets(d.sessions, from, to, weekly);
  $("kcal-title").textContent = `Spálené kalorie na pásu po ${weekly ? "týdnech" : "dnech"}`;
  renderKcalChart(buckets, weekly);
  renderTable($("kcal-table"), [weekly ? "Týden" : "Den", "kcal", "Tréninky", "Čas", "Vzdálenost"],
    buckets.filter((b) => b.count).reverse().map((b) => [
      weekly ? `od ${fmt.dayMonth.format(toDate(b.start))}` : fmt.date.format(toDate(b.start)),
      fmt.int.format(b.kcal), String(b.count), fmtDuration(b.elapsed), fmtKm(b.distance),
    ]));
}

function render() {
  const d = state.data;
  $("updated").textContent = `Data z ${fmt.dateTime.format(toDate(d.generated_at))}`;
  renderWeightTile(d.weights);
  renderSessionTile(d.sessions);
  renderCharts();
  renderTable($("sessions-table"), ["Začátek", "Čas", "Vzdálenost", "Kroky", "kcal"],
    d.sessions.slice(-10).reverse().map((s) => [
      fmt.dateTime.format(toDate(s.start)), fmtDuration(s.elapsed), fmtKm(s.distance),
      s.steps == null ? "–" : fmt.int.format(s.steps), fmt.int.format(s.kcal),
    ]), "Zatím žádný trénink.");
}

async function load() {
  const error = $("error");
  try {
    const res = await fetch("data.json", { cache: "no-cache" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    state.data = await res.json();
    error.hidden = true;
    render();
  } catch (e) {
    error.textContent = `Data se nepodařilo načíst: ${e.message}`;
    error.hidden = false;
  }
}

// --- ovládání -------------------------------------------------------------

function setupRanges() {
  const buttons = document.querySelectorAll(".ranges button");
  if (![...buttons].some((b) => Number(b.dataset.days) === state.days)) state.days = 30;
  for (const btn of buttons) {
    btn.setAttribute("aria-pressed", String(Number(btn.dataset.days) === state.days));
    btn.addEventListener("click", () => {
      state.days = Number(btn.dataset.days);
      localStorage.setItem("days", String(state.days));
      for (const b of buttons) b.setAttribute("aria-pressed", String(b === btn));
      renderCharts();
    });
  }
}

function setupResize() {
  let lastWidth = 0;
  let pending = false;
  new ResizeObserver(() => {
    const width = $("weight-chart").clientWidth;
    if (width === lastWidth || pending) return;
    lastWidth = width;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      renderCharts();
    });
  }).observe($("weight-chart"));
}

setupRanges();
setupResize();
document.addEventListener("pointerdown", (evt) => {
  if (!evt.target.closest(".chart")) hideTooltip();
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") load();
});
setInterval(() => {
  if (document.visibilityState === "visible") load();
}, REFRESH_MS);
load();
