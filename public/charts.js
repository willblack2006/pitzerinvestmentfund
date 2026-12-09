import { timeChart, isTimeLabels, destroyAllTv, loadScript, chartFailed, dataTable } from "./tvchart.js";

const CHART_SRC = "/vendor/chart.umd.js";
const CHART_CDN = "https://cdn.jsdelivr.net/npm/chart.js@4.4.4/dist/chart.umd.min.js";

// Thin Chart.js wrappers that read colors from the CSS theme tokens, respect reduced motion,
// and show a retry state if the library failed to load (served from /vendor, jsDelivr only as a fallback). Every canvas gets a text alternative
// from its caller (role="img" + aria-label).
//
// Chart.js (~200KB) is only fetched here, on first actual use, instead of via a <script> tag
// in index.html: most pages (holdings, transactions, screener, settings, …) never render a
// chart and shouldn't pay to download one.
let chartReady = null;
function ensureChart() {
  if (typeof Chart !== "undefined") return Promise.resolve();
  if (!chartReady) {
    chartReady = loadScript(CHART_SRC, CHART_CDN, () => typeof Chart !== "undefined").then((ok) => { if (!ok) chartReady = null; });
  }
  return chartReady;
}

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
// Theme tokens use light-dark() and color-mix(), which canvas libraries can't parse from the raw
// custom property. Resolve through a probe element so the chart gets a plain rgb() color.
let probe = null;
export const css = (name) => {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (!raw) return raw;
  if (!probe) { probe = document.createElement("span"); probe.style.display = "none"; document.body.appendChild(probe); }
  probe.style.color = "";
  probe.style.color = raw;
  return probe.style.color ? getComputedStyle(probe).color : raw;
};

// Categorical series colors (validated for contrast on both themes in style.css).
export const SERIES = ["--s1", "--s2", "--s3", "--s4", "--s5"];

const registry = new Map();
function track(canvas, chart) {
  registry.get(canvas)?.destroy();
  registry.set(canvas, chart);
  return chart;
}
export function destroyAll() {
  registry.forEach((c) => c.destroy());
  registry.clear();
  destroyAllTv();
}

function baseOptions({ yFormat, xTicks = 6, legend = false, stacked = false, horizontal = false } = {}) {
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: reduced() ? false : undefined,
    interaction: { mode: "index", intersect: false },
    plugins: {
      legend: { display: legend, labels: { color: css("--muted"), boxWidth: 12, usePointStyle: true } },
      tooltip: { callbacks: yFormat ? { label: (ctx) => `${ctx.dataset.label ? ctx.dataset.label + ": " : ""}${yFormat(horizontal ? ctx.parsed.x : ctx.parsed.y)}` } : {} },
    },
    scales: {
      x: { stacked, ticks: { maxTicksLimit: xTicks, color: css("--muted") }, grid: { display: false } },
      y: { stacked, ticks: { color: css("--muted"), callback: yFormat ? (v) => yFormat(v) : undefined }, grid: { color: css("--grid") } },
    },
  };
}

// The failure placeholder is a div; a retry needs a canvas again.
function canvasIn(div) {
  const c = document.createElement("canvas");
  for (const a of ["id", "role", "aria-label", "class"]) if (div.hasAttribute(a)) c.setAttribute(a, div.getAttribute(a));
  div.replaceWith(c);
  return c;
}

// "View as table" under a Chart.js canvas (the time-series charts get theirs from tvchart.js).
function addTable(canvas, labels, datasets, yFormat) {
  if (!canvas.id) return;
  const f = (v) => (Number.isFinite(v) ? (yFormat ? yFormat(v) : String(v)) : "—");
  dataTable(canvas, canvas.getAttribute("aria-label") || "Chart data", ["", ...datasets.map((d, i) => d.label || `Series ${i + 1}`)],
    () => labels.map((l, i) => [String(l), ...datasets.map((d) => f(d.data?.[i]))]));
}

export async function lineChart(canvas, spec) {
  const { labels, datasets, yFormat, legend, fill = false } = spec;
  if (!canvas) return null;
  // Anything over time (daily, monthly) draws with lightweight-charts (tvchart.js); Chart.js
  // keeps the category lines (e.g. calibration buckets).
  if (isTimeLabels(labels)) {
    return timeChart(canvas, {
      series: datasets.map((d, i) => ({ label: d.label || "", times: labels, values: d.data, color: d.color, dash: !!d.dash, type: fill && i === 0 ? "area" : "line" })),
      yFormat: yFormat ? (v) => yFormat(v) : undefined,
      legend: legend ?? datasets.length > 1,
    });
  }
  await ensureChart();
  if (!canvas.isConnected) return null;
  if (typeof Chart === "undefined") return chartFailed(canvas, (h) => lineChart(canvasIn(h), spec));
  addTable(canvas, labels, datasets, yFormat);
  return track(canvas, new Chart(canvas, {
    type: "line",
    data: {
      labels,
      datasets: datasets.map((d, i) => ({
        borderColor: css(d.color || SERIES[i]),
        backgroundColor: fill && i === 0 ? css("--chart-fill") : "transparent",
        fill: fill && i === 0,
        pointRadius: 0,
        borderWidth: i === 0 ? 2 : 1.5,
        borderDash: d.dash,
        tension: 0.15,
        ...d,
        color: undefined,
      })),
    },
    options: baseOptions({ yFormat, legend: legend ?? datasets.length > 1 }),
  }));
}

export async function barChart(canvas, spec) {
  const { labels, datasets, yFormat, legend, stacked = false, horizontal = false } = spec;
  if (!canvas) return null;
  await ensureChart();
  if (!canvas.isConnected) return null;
  if (typeof Chart === "undefined") return chartFailed(canvas, (h) => barChart(canvasIn(h), spec));
  addTable(canvas, labels, datasets, yFormat);
  const chartOpts = baseOptions({ yFormat, legend: legend ?? datasets.length > 1, stacked, xTicks: 12, horizontal });
  if (horizontal) {
    chartOpts.indexAxis = "y";
    [chartOpts.scales.x, chartOpts.scales.y] = [chartOpts.scales.y, chartOpts.scales.x];
    chartOpts.scales.y.ticks.maxTicksLimit = 40;
  }
  if (spec.onClick) {   // click a bar: onClick(label)
    chartOpts.interaction = { mode: "nearest", intersect: true, axis: horizontal ? "y" : "x" };
    chartOpts.onClick = (_e, els) => { if (els?.length) spec.onClick(labels[els[0].index]); };
    chartOpts.onHover = (e, els) => { if (e.native?.target) e.native.target.style.cursor = els?.length ? "pointer" : "default"; };
  }
  return track(canvas, new Chart(canvas, {
    type: "bar",
    data: {
      labels,
      datasets: datasets.map((d, i) => ({
        backgroundColor: Array.isArray(d.colors) ? d.colors.map(css) : css(d.color || SERIES[i]),
        borderRadius: 3,
        maxBarThickness: 36,
        ...d,
        color: undefined,
        colors: undefined,
      })),
    },
    options: chartOpts,
  }));
}
