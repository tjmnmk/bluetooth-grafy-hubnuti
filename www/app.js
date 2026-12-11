"use strict";

/* global Chart */

const DAY = 86400;
const TREND_DAYS = 7;
const REFRESH_MS = 60_000;
const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';

// --- odhad hmotnosti ------------------------------------------------------
// Výdej = 1,2 × BMR (Mifflin-St Jeor; sedavý režim vč. ~3 000 kroků a trávení)
//       + kroky nad tento základ × 0,000375 kcal/kg/krok (~0,5 kcal/kg/km, krok 0,75 m).
// Pás se nepřičítá - jeho kroky jsou v PLAN.stepsPerDay.
const PROFILE = { heightCm: 178, birthYear: 1993, male: true };
const PLAN = { intakeKcal: 6500 / 4.184, stepsPerDay: 10000, days: 180 };
const BASE_ACTIVITY = 1.2;
const BASELINE_STEPS = 3000;
const KCAL_PER_KG_PER_STEP = 0.000375;
const KCAL_PER_KG_FAT = 7700;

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
const state = { data: null, days: Number(localStorage.getItem("days") ?? 30) };
const charts = {};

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

function dailyExpenditure(kg, age) {
  const bmr = 10 * kg + 6.25 * PROFILE.heightCm - 5 * age + (PROFILE.male ? 5 : -161);
  const extraSteps = Math.max(0, PLAN.stepsPerDay - BASELINE_STEPS);
  return BASE_ACTIVITY * bmr + extraSteps * KCAL_PER_KG_PER_STEP * kg;
}

/** Den po dni od posledního 7denního průměru; výdej se přepočítává s klesající hmotností. */
function projection(startTs, startKg) {
  const out = [{ ts: startTs, kg: startKg }];
  let kg = startKg;
  for (let day = 1; day <= PLAN.days; day++) {
    const ts = addDays(startTs, day);
    const age = toDate(ts).getFullYear() - PROFILE.birthYear;
    kg -= (dailyExpenditure(kg, age) - PLAN.intakeKcal) / KCAL_PER_KG_FAT;
    out.push({ ts, kg });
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
  const lastAvg = withTrend(weights).at(-1);
  const end = projection(lastAvg.ts, lastAvg.avg).at(-1);
  meta.textContent = `${fmt.dateTime.format(toDate(ts))} · odhad za ${PLAN.days} dní ${fmt.kg.format(end.kg)} kg`;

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

function themeColors() {
  const css = getComputedStyle(document.documentElement);
  const v = (name) => css.getPropertyValue(name).trim();
  return {
    surface: v("--surface"),
    text: v("--text-primary"),
    textSecondary: v("--text-secondary"),
    grid: v("--grid"),
    axis: v("--axis"),
    border: v("--border"),
    series1: v("--series-1"),
    series2: v("--series-2"),
  };
}

/** Zruší starý graf v kontejneru; vrátí nový canvas, nebo null a zobrazí hlášku. */
function mountCanvas(key, container, hasData, emptyText) {
  charts[key]?.destroy();
  delete charts[key];
  if (!hasData) {
    const p = document.createElement("p");
    p.className = "empty";
    p.textContent = emptyText;
    container.replaceChildren(p);
    return null;
  }
  const canvas = document.createElement("canvas");
  container.replaceChildren(canvas);
  return canvas;
}

function baseOptions(c) {
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    interaction: { mode: "nearest", axis: "x", intersect: false },
    plugins: {
      legend: { display: false },
      tooltip: {
        backgroundColor: c.surface,
        titleColor: c.text,
        bodyColor: c.text,
        borderColor: c.border,
        borderWidth: 1,
        padding: 8,
        usePointStyle: true,
        boxPadding: 4,
      },
    },
  };
}

function yScale(c, extra) {
  return {
    grid: { color: c.grid },
    border: { display: false },
    ticks: { color: c.textSecondary },
    ...extra,
  };
}

/** Popisky časové osy zarovnané na půlnoc / začátek týdne / měsíce. */
function timeTicks(t0, t1, widthPx) {
  const maxTicks = Math.max(2, Math.floor(widthPx / 70));
  const spanDays = (t1 - t0) / DAY;
  const ticks = [];
  const dayStep = [1, 2, 3, 7, 14].find((s) => spanDays / s <= maxTicks);
  if (dayStep) {
    let t = dayStep >= 7 ? startOfWeek(t0) : startOfDay(t0);
    while (t < t0) t = addDays(t, dayStep);
    for (; t <= t1; t = addDays(t, dayStep)) ticks.push({ value: t, label: fmt.dayMonth.format(toDate(t)) });
    return ticks;
  }
  const monthStep = [1, 2, 3, 6, 12].find((s) => spanDays / (s * 30.44) <= maxTicks) ?? 24;
  const d = toDate(startOfDay(t0));
  d.setDate(1);
  d.setMonth(d.getMonth() + 1);
  while (d.getMonth() % Math.min(monthStep, 12)) d.setMonth(d.getMonth() + 1);
  for (; fromDate(d) <= t1; d.setMonth(d.getMonth() + monthStep)) {
    ticks.push({ value: fromDate(d), label: fmt.monthYear.format(d) });
  }
  return ticks;
}

/** Svislá čára "dnes" v grafu hmotnosti. */
const todayLinePlugin = {
  id: "todayLine",
  afterDatasetsDraw(chart, _args, opts) {
    if (opts.x == null) return;
    const x = chart.scales.x.getPixelForValue(opts.x);
    const { top, bottom, left, right } = chart.chartArea;
    if (x < left || x > right) return;
    const ctx = chart.ctx;
    ctx.save();
    ctx.strokeStyle = opts.color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, bottom);
    ctx.stroke();
    ctx.fillStyle = opts.textColor;
    ctx.font = `11px ${FONT}`;
    ctx.fillText("dnes", x + 4, bottom - 4);
    ctx.restore();
  },
};

// --- graf hmotnosti -------------------------------------------------------

/** points = vážení v období (s 7denním průměrem), proj = odhad od posledního průměru, nebo null. */
function renderWeightChart(points, proj, t0, now) {
  const canvas = mountCanvas("weight", $("weight-chart"), points.length > 0 || proj !== null,
    "V tomto období žádné vážení.");
  if (!canvas) return;
  const c = themeColors();
  const t1 = proj ? Math.max(now, proj.at(-1).ts) : now;
  const options = baseOptions(c);

  options.scales = {
    x: {
      type: "linear",
      min: t0,
      max: t1,
      grid: { display: false },
      border: { color: c.axis },
      afterBuildTicks: (axis) => {
        axis.ticks = timeTicks(t0, t1, axis.chart.chartArea?.width || axis.chart.width);
      },
      ticks: {
        color: c.textSecondary,
        autoSkip: false,
        maxRotation: 0,
        callback(value, index, ticks) {
          return ticks[index]?.label ?? "";
        },
      },
    },
    y: yScale(c, {
      grace: "5%",
      ticks: { color: c.textSecondary, callback: (v) => (Number.isInteger(v) ? fmt.int : fmt.kg).format(v) },
    }),
  };
  options.plugins.todayLine = { x: t1 > now ? now : null, color: c.axis, textColor: c.textSecondary };
  options.plugins.tooltip.callbacks = {
    title: (items) => {
      const it = items[0];
      return (it.dataset.forecast ? fmt.date : fmt.dateTime).format(toDate(it.parsed.x));
    },
    label: (it) => `${it.dataset.label}: ${fmt.kg.format(it.parsed.y)} kg`,
  };

  const datasets = [
    {
      label: "Vážení",
      data: points.map((p) => ({ x: p.ts, y: p.kg })),
      showLine: false,
      pointRadius: 4,
      pointHoverRadius: 6,
      pointBackgroundColor: c.series1,
      pointBorderColor: c.surface,
      pointBorderWidth: 2,
      order: 0,
    },
    {
      label: "Průměr 7 dní",
      data: points.map((p) => ({ x: p.ts, y: p.avg })),
      showLine: true,
      borderColor: c.series2,
      borderWidth: 2,
      pointRadius: 0,
      pointHoverRadius: 0,
      pointStyle: "line",
      order: 1,
    },
  ];
  if (proj) {
    datasets.push({
      label: "Odhad",
      forecast: true,
      data: proj.map((p) => ({ x: p.ts, y: p.kg })),   // začíná posledním průměrem
      showLine: true,
      borderColor: c.series2,
      borderWidth: 2,
      borderDash: [6, 4],
      pointRadius: 0,
      pointHoverRadius: 4,
      pointHoverBackgroundColor: c.series2,
      pointHoverBorderColor: c.surface,
      pointHoverBorderWidth: 2,
      pointStyle: "line",
      order: 2,
    });
  }

  charts.weight = new Chart(canvas, {
    type: "scatter",
    data: { datasets },
    options,
    plugins: [todayLinePlugin],
  });
}

// --- graf kalorií ---------------------------------------------------------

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
  const canvas = mountCanvas("kcal", $("kcal-chart"), buckets.some((b) => b.count > 0),
    "V tomto období žádný trénink.");
  if (!canvas) return;
  const c = themeColors();
  const options = baseOptions(c);
  options.interaction = { mode: "index", intersect: false };
  options.scales = {
    x: {
      grid: { display: false },
      border: { color: c.axis },
      ticks: { color: c.textSecondary, maxRotation: 0, autoSkip: true, autoSkipPadding: 16 },
    },
    y: yScale(c, {
      beginAtZero: true,
      ticks: { color: c.textSecondary, precision: 0, callback: (v) => fmt.int.format(v) },
    }),
  };
  options.plugins.tooltip.usePointStyle = false;
  options.plugins.tooltip.displayColors = false;
  options.plugins.tooltip.callbacks = {
    title: (items) => bucketTitle(buckets[items[0].dataIndex], weekly),
    label: (it) => bucketSummary(buckets[it.dataIndex]),
  };

  charts.kcal = new Chart(canvas, {
    type: "bar",
    data: {
      labels: buckets.map((b) => fmt.dayMonth.format(toDate(b.start))),
      datasets: [{
        label: "kcal",
        data: buckets.map((b) => b.kcal),
        backgroundColor: c.series1,
        hoverBackgroundColor: c.series1,
        borderRadius: 4,
        borderSkipped: "start",
        maxBarThickness: 24,
        categoryPercentage: 0.9,
        barPercentage: 0.9,
      }],
    },
    options,
  });
}

// --- vykreslení -----------------------------------------------------------

function renderCharts() {
  const d = state.data;
  if (!d) return;
  const { from, to } = currentRange();

  const trend = withTrend(d.weights);
  const last = trend.at(-1);
  // V grafu odhad na polovinu zvoleného období (max PLAN.days), ať nepřebije skutečná data.
  const forecastDays = Math.min(PLAN.days, Math.max(7, Math.round((to - from) / DAY / 2)));
  const proj = last ? projection(last.ts, last.avg).slice(0, forecastDays + 1) : null;
  const points = trend.filter((p) => p.ts >= from);
  renderWeightChart(points, proj, from, to);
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

Chart.defaults.font.family = FONT;
Chart.defaults.font.size = 11;

setupRanges();
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", renderCharts);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") load();
});
setInterval(() => {
  if (document.visibilityState === "visible") load();
}, REFRESH_MS);
load();
