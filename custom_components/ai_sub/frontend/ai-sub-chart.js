/**
 * AI Sub chart card.
 *
 * A self-contained Lovelace card for the `daily_usage` sensor of the AI Sub
 * integration.  It deliberately does not use apexcharts-card: that card can
 * only anchor its x-axis to calendar units (``month``, ``day``, ...), while a
 * subscription period is anchored to the renewal date.  Here the window comes
 * from the sensor attributes, so the axis is
 *
 *     window_start -> window_end        (period_end - 30 days -> period_end)
 *
 * and it keeps working across a renewal, when the cumulative total drops back
 * to zero and both the allowance axis and the budget line must stay put.
 *
 * Config:
 *
 *     type: custom:ai-sub-chart
 *     entity: sensor.<account>_daily_usage
 *     title: Daily spend vs linear pace   # optional
 *     height: 360                          # optional, pixels
 *     currency: "$"                        # optional, from the sensor unit
 */

const DEFAULT_HEIGHT = 360;
const DEFAULT_WIDTH = 620;
const WINDOW_DAYS = 30;

const COLORS = {
  daily: "#4fc3f7",
  cumulative: "#66bb6a",
  budget: "#ffa726",
  pace: "#ab47bc",
};

const TEXT = "var(--primary-text-color, #e1e1e1)";
const MUTED = "var(--secondary-text-color, #9e9e9e)";
const GRID = "var(--divider-color, rgba(127, 127, 127, 0.24))";

/* ------------------------------------------------------------------ maths */

const CURRENCY_SYMBOLS = { USD: "$", EUR: "\u20ac", GBP: "\u00a3", CAD: "C$", AUD: "A$" };

function currencySymbol(code) {
  const value = String(code || "").trim();
  if (!value) return "$";
  return CURRENCY_SYMBOLS[value.toUpperCase()] || value;
}

function num(value) {
  const parsed = typeof value === "string" ? parseFloat(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : null;
}

function parseDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Local midnight of a date, as epoch ms (DST-safe via the date components). */
function midnight(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** Epoch ms of a local "YYYY-MM-DD" day, at local noon to dodge DST edges. */
function dayMs(iso) {
  if (typeof iso !== "string") return null;
  const parts = iso.slice(0, 10).split("-").map(Number);
  if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) {
    return null;
  }
  return new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0).getTime();
}

function niceStep(raw) {
  if (!(raw > 0)) return 1;
  const magnitude = Math.pow(10, Math.floor(Math.log10(raw)));
  const scaled = raw / magnitude;
  const step = scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 2.5 ? 2.5 : scaled <= 5 ? 5 : 10;
  return step * magnitude;
}

function niceMax(value) {
  if (!(value > 0)) return 1;
  const step = niceStep(value / 4);
  return step * Math.max(Math.ceil(value / step), 1);
}

/** An axis top made of four round tick steps, so labels stay readable. */
function niceAxis(value, intervals = 4) {
  if (!(value > 0)) return 1;
  return niceStep(value / intervals) * intervals;
}

function money(value) {
  const parsed = num(value);
  return parsed === null ? "–" : parsed.toFixed(2);
}

function clamp(value, low, high) {
  return Math.min(Math.max(value, low), high);
}

function escapeText(value) {
  return String(value).replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char],
  );
}

function shortDate(date) {
  return date.toLocaleDateString(undefined, { day: "2-digit", month: "short" });
}

/**
 * Work out the chart window from the sensor attributes.
 *
 * `window_start`/`window_end` are computed by the integration; the period dates
 * and the first/last day are fallbacks for an older sensor or a provider that
 * only reports one end of the subscription.
 */
function resolveWindow(attrs) {
  const end =
    parseDate(attrs.window_end) ||
    parseDate(attrs.period_end) ||
    parseDate(attrs.period_start);
  const start =
    parseDate(attrs.window_start) ||
    parseDate(attrs.period_start) ||
    (end ? new Date(end.getTime() - WINDOW_DAYS * 86400000) : null);
  if (!start || !end || end.getTime() <= start.getTime()) return null;
  return { start, end };
}

/* --------------------------------------------------------------- renderer */

function buildChart(attrs, width, height, title, currency) {
  const window = resolveWindow(attrs);
  if (!window) {
    return {
      svg: "",
      empty: "This sensor does not report a billing window yet.",
    };
  }

  const days = Array.isArray(attrs.days) ? attrs.days : [];
  const cumulative = Array.isArray(attrs.cumulative) ? attrs.cumulative : [];
  const maxUsd = num(attrs.max_usd);
  // Both axes share the plan allowance, so one label column is enough.
  const sharedScale = maxUsd !== null && maxUsd > 0;

  const startMs = midnight(window.start);
  const endMs = window.end.getTime();
  const spanMs = Math.max(endMs - startMs, 1);

  const pad = { top: 34, right: 48, bottom: 26, left: sharedScale ? 14 : 44 };
  const plot = {
    x: pad.left,
    y: pad.top,
    w: Math.max(width - pad.left - pad.right, 10),
    h: Math.max(height - pad.top - pad.bottom, 10),
  };

  const byDate = new Map();
  for (const entry of cumulative) {
    const at = dayMs(entry && entry.date);
    const value = num(entry && entry.usd);
    if (at !== null && value !== null) byDate.set(entry.date.slice(0, 10), value);
  }
  const points = [];
  for (const entry of days) {
    const at = dayMs(entry && entry.date);
    const value = num(entry && entry.usd);
    if (at === null || value === null) continue;
    if (at + 86400000 <= startMs || at >= endMs) continue;
    points.push({
      key: entry.date.slice(0, 10),
      at,
      usd: value,
      total: byDate.has(entry.date.slice(0, 10))
        ? byDate.get(entry.date.slice(0, 10))
        : value,
    });
  }

  const xOf = (ms) => plot.x + (clamp(ms, startMs, endMs) - startMs) / spanMs * plot.w;
  const daySpan = 86400000;

  // Left axis: $/day. Pinned to the plan allowance (the "max usage" the
  // dashboard shows) so the columns and the cumulative line share one scale and
  // neither axis re-scales as the period fills up.
  const dailyMax = sharedScale
    ? maxUsd
    : niceAxis(Math.max(0, ...points.map((point) => point.usd)));
  const yDaily = (value) => plot.y + plot.h - (clamp(value, 0, dailyMax) / dailyMax) * plot.h;

  // Right axis: cumulative $, pinned to the plan allowance so the budget line
  // is a full diagonal instead of leaving the plot after a renewal.
  const lastTotal = points.length ? points[points.length - 1].total : 0;
  const cumMax = maxUsd && maxUsd > 0 ? maxUsd : niceMax(Math.max(lastTotal, 0));
  const yCum = (value) => plot.y + plot.h - (clamp(value, 0, cumMax) / cumMax) * plot.h;

  const parts = [];
  const add = (markup) => parts.push(markup);

  add(`<svg class="chart" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${escapeText(title)}">`);

  // Horizontal grid, shared by both axes (four intervals).
  for (let index = 0; index <= 4; index += 1) {
    const y = plot.y + (plot.h / 4) * index;
    const daily = dailyMax - (dailyMax / 4) * index;
    const cum = cumMax - (cumMax / 4) * index;
    add(
      `<line x1="${plot.x}" y1="${y}" x2="${plot.x + plot.w}" y2="${y}" stroke="${GRID}" stroke-width="1" stroke-dasharray="3 4"/>`,
    );
    if (!sharedScale) {
      add(
        `<text x="${plot.x - 8}" y="${y + 4}" text-anchor="end" fill="${MUTED}" font-size="10">${daily.toFixed(daily < 10 ? 2 : 0)}</text>`,
      );
    }
    add(
      `<text x="${plot.x + plot.w + 8}" y="${y + 4}" text-anchor="start" fill="${MUTED}" font-size="10">${cum.toFixed(cumMax < 20 ? 1 : 0)}</text>`,
    );
  }

  // Linear budget for the period, sliced to the charted window.
  const budget = Array.isArray(attrs.pace) ? attrs.pace : [];
  if (budget.length >= 2 && maxUsd !== null) {
    const from = num(budget[0] && budget[0].usd) ?? 0;
    const to = num(budget[1] && budget[1].usd) ?? maxUsd;
    add(
      `<line x1="${plot.x}" y1="${yCum(from)}" x2="${plot.x + plot.w}" y2="${yCum(to)}" stroke="${COLORS.budget}" stroke-width="2" stroke-linecap="round"/>`,
    );
  }

  // One column per day, positioned by real time so a partial first/last day is
  // drawn narrower instead of pretending the period started at midnight.
  for (const point of points) {
    const slotStart = Math.max(point.at - daySpan / 2, startMs);
    const slotEnd = Math.min(point.at + daySpan / 2, endMs);
    const slotWidth = Math.max((slotEnd - slotStart) / spanMs * plot.w, 1.5);
    const centre = xOf((slotStart + slotEnd) / 2);
    const barWidth = Math.max(slotWidth * 0.55, 1.5);
    const left = clamp(centre - barWidth / 2, plot.x, plot.x + plot.w - barWidth);
    const top = yDaily(point.usd);
    const barHeight = Math.max(plot.y + plot.h - top, point.usd > 0 ? 1 : 0);
    add(
      `<rect x="${left.toFixed(1)}" y="${top.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${Math.max(barHeight, 0).toFixed(1)}" rx="2" fill="${COLORS.daily}" opacity="0.9"><title>${escapeText(point.key)} · ${currency}${money(point.usd)}</title></rect>`,
    );
  }

  // Actual cumulative.
  if (points.length > 1) {
    const path = points
      .map((point, index) => `${index === 0 ? "M" : "L"}${xOf(point.at).toFixed(1)},${yCum(point.total).toFixed(1)}`)
      .join(" ");
    add(
      `<path d="${path}" fill="none" stroke="${COLORS.cumulative}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>`,
    );
  }
  for (const point of points.slice(-1)) {
    add(
      `<circle cx="${xOf(point.at).toFixed(1)}" cy="${yCum(point.total).toFixed(1)}" r="3" fill="${COLORS.cumulative}"/>`,
    );
  }

  // Suggested pace: from where the account is now to the allowance at renewal.
  const now = Date.now();
  if (maxUsd !== null && lastTotal !== null) {
    add(
      `<line x1="${xOf(now).toFixed(1)}" y1="${yCum(lastTotal).toFixed(1)}" x2="${plot.x + plot.w}" y2="${yCum(maxUsd)}" stroke="${COLORS.pace}" stroke-width="2" stroke-dasharray="6 5" stroke-linecap="round"/>`,
    );
  }

  // "Now" marker, only while the renewal is still ahead.
  if (now >= startMs && now <= endMs) {
    const x = xOf(now);
    add(
      `<line x1="${x.toFixed(1)}" y1="${plot.y}" x2="${x.toFixed(1)}" y2="${plot.y + plot.h}" stroke="${MUTED}" stroke-width="1" stroke-dasharray="2 4"/>`,
    );
    const anchor = x > plot.x + plot.w - 60 ? "end" : "start";
    add(
      `<text x="${(x + (anchor === "end" ? -6 : 6)).toFixed(1)}" y="${plot.y + 14}" text-anchor="${anchor}" fill="${MUTED}" font-size="10" stroke="var(--card-background-color, #1c1c1c)" stroke-width="3" paint-order="stroke">now</text>`,
    );
  }

  // X axis: five evenly spaced day boundaries, always ending on the renewal.
  for (let index = 0; index <= 4; index += 1) {
    const at = startMs + (spanMs / 4) * index;
    const x = plot.x + (plot.w / 4) * index;
    const anchor = index === 0 ? "start" : index === 4 ? "end" : "middle";
    const label = shortDate(new Date(index === 4 ? endMs : at));
    add(
      `<text x="${x.toFixed(1)}" y="${height - 8}" text-anchor="${anchor}" fill="${MUTED}" font-size="10">${escapeText(label)}</text>`,
    );
  }

  if (!sharedScale) {
    add(
      `<text x="${plot.x}" y="${plot.y - 10}" fill="${MUTED}" font-size="10">${currency}/day</text>`,
    );
  }
  add(
    `<text x="${plot.x + plot.w}" y="${plot.y - 10}" text-anchor="end" fill="${MUTED}" font-size="10">cumulative ${currency}</text>`,
  );

  if (!points.length) {
    add(
      `<text x="${plot.x + plot.w / 2}" y="${plot.y + plot.h / 2}" text-anchor="middle" fill="${MUTED}" font-size="12">No usage recorded in this period yet</text>`,
    );
  }

  add("</svg>");

  return {
    svg: parts.join(""),
    header: {
      total: lastTotal,
      max: maxUsd,
      today: points.length ? points[points.length - 1].usd : null,
    },
  };
}

/* ------------------------------------------------------------------- card */

class AiSubChartCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._config = null;
    this._hass = null;
    this._signature = "";
    this._width = 0;
    this._observer = new ResizeObserver(() => this._resize());
  }

  static getStubConfig(hass) {
    const entity = Object.keys(hass.states).find((id) =>
      /^sensor\..+_daily_usage$/.test(id),
    );
    return { entity: entity || "" };
  }

  setConfig(config) {
    if (!config || !config.entity) {
      throw new Error("ai-sub-chart: 'entity' is required");
    }
    this._config = { ...config };
    this._signature = "";
    this._render();
  }

  getCardSize() {
    return Math.ceil((this._config?.height || DEFAULT_HEIGHT) / 50) + 1;
  }

  connectedCallback() {
    this._observer.observe(this);
  }

  disconnectedCallback() {
    this._observer.disconnect();
  }

  set hass(hass) {
    this._hass = hass;
    const state = hass?.states?.[this._config?.entity];
    const signature = state
      ? `${state.last_updated}|${state.state}`
      : "missing";
    if (signature === this._signature) return;
    this._signature = signature;
    this._render();
  }

  _resize() {
    const width = Math.round(this.getBoundingClientRect().width || 0);
    if (width <= 0 || Math.abs(width - this._width) < 8) return;
    this._width = width;
    this._render();
  }

  _render() {
    if (!this._config) return;

    const height = Math.round(this._config.height || DEFAULT_HEIGHT);
    const width = this._width || Math.round(this.getBoundingClientRect().width) || DEFAULT_WIDTH;
    this._width = width;

    const title = this._config.title || "Daily spend vs linear pace";
    const state = this._hass?.states?.[this._config.entity];
    const attrs = state?.attributes || {};
    const currency = currencySymbol(
      this._config.currency ||
        attrs.currency ||
        (attrs.unit_of_measurement && attrs.unit_of_measurement !== "%"
          ? String(attrs.unit_of_measurement).replace(/\/day$/i, "")
          : "USD"),
    );

    let body;
    if (!state) {
      body = `<div class="empty">Entity ${escapeText(this._config.entity)} not found.</div>`;
    } else if (state.state === "unavailable" || state.state === "unknown") {
      body = `<div class="empty">Usage data unavailable.</div>`;
    } else {
      const result = buildChart(attrs, width, height, title, currency);
      if (!result.svg) {
        body = `<div class="empty">${escapeText(result.empty || "No data")}</div>`;
      } else {
        const total = money(result.header.total);
        const max = money(result.header.max);
        const today = money(result.header.today);
        body = `
          <div class="header">
            <span class="title">${escapeText(title)}</span>
            <span class="summary">${currency}${today} today · ${currency}${total} of ${currency}${max}</span>
          </div>
          ${result.svg}
          <div class="legend">
            <span><i style="background:${COLORS.daily}"></i>Daily spend</span>
            <span><i style="background:${COLORS.cumulative}"></i>Actual cumulative</span>
            <span><i style="background:${COLORS.budget}"></i>Linear budget</span>
            <span><i style="background:${COLORS.pace}"></i>Suggested pace</span>
          </div>`;
      }
    }

    this.shadowRoot.innerHTML = `
      <style>
        :host { display: block; }
        .header {
          display: flex; align-items: baseline; justify-content: space-between;
          gap: 12px; padding: 0 4px 2px;
          font-family: var(--paper-font-body1_-_font-family, inherit);
        }
        .title { font-size: 15px; font-weight: 500; color: ${TEXT}; }
        .summary { font-size: 12px; color: ${MUTED}; white-space: nowrap; }
        .chart { display: block; width: 100%; height: auto; overflow: visible; }
        .legend {
          display: flex; flex-wrap: wrap; gap: 4px 14px;
          padding: 2px 4px 0; font-size: 11px; color: ${MUTED};
        }
        .legend span { display: inline-flex; align-items: center; gap: 5px; }
        .legend i { width: 8px; height: 8px; border-radius: 50%; display: inline-block; }
        .empty {
          padding: 24px 8px; text-align: center; font-size: 13px; color: ${MUTED};
        }
      </style>
      ${body}`;
  }
}

if (!customElements.get("ai-sub-chart")) {
  customElements.define("ai-sub-chart", AiSubChartCard);
}

window.customCards = window.customCards || [];
if (!window.customCards.some((card) => card.type === "ai-sub-chart")) {
  window.customCards.push({
    type: "ai-sub-chart",
    name: "AI Sub chart",
    description: "Daily spend against the linear budget of the current subscription period.",
    preview: false,
  });
}
