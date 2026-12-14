const { Resvg } = require("@resvg/resvg-js");

// Draws the pick lists as PNGs that read well on a phone, for the daily
// WhatsApp messages. Everything for one message goes in ONE picture: with
// several images in a row, phones often show only the first and leave the
// rest on "Waiting for this message".

const W = 1720;
const PAD = 48;
const ROW = 46;
const FONT = "DejaVu Sans, Noto Sans, Arial, sans-serif";
const C = {
    bg: "#ffffff",
    ink: "#17202b",
    muted: "#5d6b7a",
    line: "#e3e8ee",
    band: "#f4f7fa",
    accent: "#1f5fae",
    up: "#0f7a4f",
    down: "#b8342c",
};

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const signed = (v) => (v == null ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`);
const money = (v) => (v == null ? "—" : `₹${Number(v).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`);
const moveFill = (v) => (v == null ? C.muted : v >= 0 ? C.up : C.down);
const one = (v) => `${v >= 0 ? "+" : ""}${v.toFixed(1)}`;
const range = (r) => (r.rangeLow == null || r.rangeHigh == null ? "—" : `${one(r.rangeLow)} to ${one(r.rangeHigh)}%`);
const peText = (r) => (r.pe != null ? r.pe.toFixed(1) : r.eps != null && r.eps <= 0 ? "Loss" : "—");
// The 1h / 2h column only when some row has the data (the minute sync can lag).
const hasMoves = (rows) => rows.some((r) => r.move1h != null || r.move2h != null);
const shortSym = (s) => (s.length > 16 ? `${s.slice(0, 15)}…` : s);

function formatDay(day) {
    const d = new Date(`${day}T00:00:00Z`);
    return d.toLocaleDateString("en-GB", { weekday: "short", day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
}

function text(x, y, s, { size = 26, weight = 400, fill = C.ink, anchor = "start" } = {}) {
    return `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${esc(s)}</text>`;
}

function toPng(parts, height) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" viewBox="0 0 ${W} ${height}"><rect width="100%" height="100%" fill="${C.bg}"/>${parts.join("")}</svg>`;
    return new Resvg(svg, { font: { loadSystemFonts: true, defaultFontFamily: "DejaVu Sans" }, fitTo: { mode: "width", value: W } }).render().asPng();
}

/**
 * A table: header row, rule, striped rows. `cols` is
 * [{ head, x, anchor, cell: (row, i) => [string, styleOptions] }].
 * Returns { svg, y } with y just below the table.
 */
function table(y, cols, rows, empty = "No stock met the threshold today.") {
    const out = [];
    cols = cols.filter(Boolean);
    for (const c of cols) out.push(text(c.x, y + 30, c.head.toUpperCase(), { size: 19, weight: 700, fill: C.muted, anchor: c.anchor }));
    y += 44;
    out.push(`<rect x="${PAD}" y="${y}" width="${W - 2 * PAD}" height="2" fill="${C.line}"/>`);
    if (!rows.length) {
        out.push(text(PAD + 8, y + 40, empty, { size: 24, fill: C.muted }));
        return { svg: out.join(""), y: y + 64 };
    }
    rows.forEach((r, i) => {
        const top = y + i * ROW;
        if (i % 2 === 1) out.push(`<rect x="${PAD}" y="${top + 2}" width="${W - 2 * PAD}" height="${ROW}" fill="${C.band}"/>`);
        for (const c of cols) {
            const [s, style] = c.cell(r, i);
            if (Array.isArray(s)) {
                // Several coloured pieces in one cell: [[text, fill], ...].
                const spans = s.map(([t, fill]) => `<tspan fill="${fill}">${esc(t)}</tspan>`).join("");
                out.push(`<text x="${c.x}" y="${top + 32}" font-family="${FONT}" font-size="${style?.size ?? 24}" text-anchor="${c.anchor}">${spans}</text>`);
            } else out.push(text(c.x, top + 32, s, { size: 24, ...style, anchor: c.anchor }));
        }
    });
    return { svg: out.join(""), y: y + rows.length * ROW + 24 };
}

// Shared columns.
const colRank = { head: "#", x: PAD + 8, anchor: "start", cell: (r, i) => [String(r.rank ?? i + 1), { fill: C.muted }] };
const colStock = { head: "Stock", x: PAD + 70, anchor: "start", cell: (r) => [shortSym(r.symbol), { size: 26, weight: 700 }] };
const colRange = (x) => ({ head: "Likely range", x, anchor: "end", cell: (r) => [range(r), { size: 22, fill: C.muted }] });
const colPe = (x) => ({ head: "P/E", x, anchor: "end", cell: (r) => [peText(r), { fill: r.pe == null && r.eps != null && r.eps <= 0 ? C.down : C.ink }] });
// Move in the last 1 and 2 hours of the session, as "+1.6% / +2.1%".
const pct1 = (v) => (v == null ? "—" : `${one(v)}%`);
const colMoves = (x) => ({
    head: "Last 1h / 2h",
    x,
    anchor: "end",
    cell: (r) => [[[pct1(r.move1h), moveFill(r.move1h)], [" / ", C.muted], [pct1(r.move2h), moveFill(r.move2h)]], { size: 24 }],
});

// Last close with that session's % change, as "₹34.61  +5.0%".
const colClose = (x, head = "Last close") => ({
    head,
    x,
    anchor: "end",
    cell: (r) => [r.dayChange == null ? [[money(r.lastClose), C.muted]] : [[money(r.lastClose), C.muted], ["  ", C.muted], [pct1(r.dayChange), moveFill(r.dayChange)]], { size: 24 }],
});

// News (services/news.js): "▲ Deal/JV", "▼ Broker view", "● Results due".
const hasNews = (rows) => rows.some((r) => r.news);
const NEWS_MARK = { positive: ["▲ ", C.up], negative: ["▼ ", C.down], neutral: ["• ", C.muted], event: ["● ", C.accent] };
const colNews = (x) => ({
    head: "News",
    x,
    anchor: "start",
    cell: (r) => {
        if (!r.news) return ["—", { fill: C.muted }];
        const [mark, fill] = NEWS_MARK[r.news.sentiment] || NEWS_MARK.neutral;
        return [[[mark, fill], [r.news.label, r.news.sentiment === "neutral" ? C.ink : fill]], { size: 22 }];
    },
});

// Next-day lists: #, stock, chance, expected, P/E, likely range, last 1h / 2h, news, last close.
function listColumns(confKey, confLabel, showMoves = true, showNews = false) {
    if (!showNews) {
        return [
            colRank,
            colStock,
            { head: confLabel, x: 560, anchor: "end", cell: (r) => [r[confKey] == null ? "–" : `${r[confKey].toFixed(1)}%`, { size: 26, weight: 700, fill: C.accent }] },
            { head: "Expected", x: 700, anchor: "end", cell: (r) => [signed(r.expected), { fill: moveFill(r.expected) }] },
            colPe(810),
            colRange(1020),
            showMoves && colMoves(1250),
            colClose(W - PAD - 8, "Last close (day %)"),
        ];
    }
    return [
        colRank,
        colStock,
        { head: confLabel, x: 540, anchor: "end", cell: (r) => [r[confKey] == null ? "–" : `${r[confKey].toFixed(1)}%`, { size: 26, weight: 700, fill: C.accent }] },
        { head: "Expected", x: 670, anchor: "end", cell: (r) => [signed(r.expected), { fill: moveFill(r.expected) }] },
        colPe(765),
        colRange(965),
        showMoves && colMoves(1175),
        colNews(1210),
        colClose(W - PAD - 8, "Last close (day %)"),
    ];
}

const LISTS = [
    { key: "big-jump", title: "Big Jump · probability of a 4%+ rise", rows: "up4", conf: "chanceUp4", label: "Chance 4%+" },
    { key: "steady", title: "Steady Rise · probability of a 2–4% rise", rows: "up2", conf: "chanceBand", label: "Chance 2-4%" },
    { key: "positive", title: "Positive Signal · probability of a 2%+ rise", rows: "positive", conf: "chanceUp2", label: "Chance 2%+" },
];
// Sent alone to WHATSAPP_MOVERS_TO (renderPicksPngs(picks, [MOVERS])).
const MOVERS = { key: "movers", title: "Biggest Expected Movers · largest expected rise", rows: "movers", conf: "chanceUp2", label: "Chance 2%+" };
const UNIVERSE = "Liquid NSE equities (₹20 Cr+ average daily turnover)";

// Intraday: #, stock, model expects, open gap (after 9:15), P/E, likely range, last 1h / 2h, price.
function intradayColumns(has920, showMoves = true, showGap = false) {
    return [
        colRank,
        colStock,
        { head: "Model expects", x: 580, anchor: "end", cell: (r) => [signed(r.expected), { size: 26, weight: 700, fill: moveFill(r.expected) }] },
        showGap && { head: "Open gap", x: 710, anchor: "end", cell: (r) => [signed(r.openGap), { fill: moveFill(r.openGap) }] },
        colPe(showGap ? 800 : 720),
        colRange(showGap ? 1000 : 940),
        showMoves && colMoves(showGap ? 1200 : 1180),
        has920 && colClose(1500, "Last close (day %)"),
        has920
            ? { head: "9:20 price", x: W - PAD - 8, anchor: "end", cell: (r) => [money(r.entry), { fill: C.ink }] }
            : colClose(W - PAD - 8, "Last close (day %)"),
    ];
}

function intradayBlock(y, picks) {
    const out = [];
    // Before 9:20 (the morning report) there is no 9:20 price yet: show the last close.
    const has920 = [...picks.long, ...picks.short].every((r) => r.entry != null);
    const moves = hasMoves([...picks.long, ...picks.short]);
    const gap = [...picks.long, ...picks.short].some((r) => r.openGap != null);
    const cols = intradayColumns(has920, moves, gap);
    for (const [title, hint, color, rows] of [
        ["Long", "Expected to rise · buy at 9:20, exit by 3:14", C.up, picks.long],
        ["Short", "Expected to fall · sell at 9:20, cover by 3:14", C.down, picks.short],
    ]) {
        out.push(`<rect x="${PAD}" y="${y + 8}" width="10" height="44" rx="3" fill="${color}"/>`);
        out.push(text(PAD + 24, y + 42, title, { size: 34, weight: 700, fill: color }));
        out.push(text(PAD + 24, y + 76, hint, { size: 21, fill: C.muted }));
        const t = table(y + 92, cols, rows, "No picks.");
        out.push(t.svg);
        y = t.y + 8;
    }
    return { svg: out.join(""), y };
}

// Brand bar across the top, so a picture can be shared on its own.
const BRAND = "StockML";
const SITE_URL = "stockml.duckdns.org";
const BAR = 80;
function brandBar(right) {
    return [
        `<rect x="0" y="0" width="${W}" height="${BAR}" fill="#10233f"/>`,
        `<rect x="0" y="${BAR}" width="${W}" height="4" fill="#2f7de1"/>`,
        text(PAD, 52, BRAND, { size: 34, weight: 700, fill: "#ffffff" }),
        text(PAD + 175, 51, "NSE Market Signals", { size: 22, fill: "#a9bdd6" }),
        text(W - PAD, 51, right, { size: 22, fill: "#d6e2f0", anchor: "end" }),
    ].join("");
}

const DISCLAIMER = "For information only; not investment advice. Markets carry risk and past results do not guarantee future returns.";

// Notes, a rule, the disclaimer and the site. Returns { svg, y } at the bottom edge.
function footer(y, notes) {
    const out = [`<rect x="${PAD}" y="${y + 8}" width="${W - 2 * PAD}" height="2" fill="${C.line}"/>`];
    y += 40;
    for (const n of notes) {
        out.push(text(PAD, y, n, { size: 19, fill: C.muted }));
        y += 28;
    }
    out.push(text(PAD, y + 4, DISCLAIMER, { size: 18, fill: "#8794a3" }));
    out.push(text(W - PAD, y + 4, SITE_URL, { size: 19, weight: 700, fill: C.accent, anchor: "end" }));
    return { svg: out.join(""), y: y + 4 + PAD - 8 };
}

function heading(y, title, subtitle) {
    return {
        svg: text(PAD, y + 40, title, { size: 38, weight: 700 }) + text(PAD, y + 80, subtitle, { size: 21, fill: C.muted }),
        y: y + 100,
    };
}

const FOOTNOTE = "Likely range: expected move ± the stock's typical move; about 2 days in 3 land inside.";

/**
 * The 11:00 KST message as ONE picture: Big jump, Steady rise and Positive
 * signal (next-day model), then the intraday buy 5 / short 5 (evening model)
 * when given.
 */
function renderReportPng(picks, intraday) {
    const parts = [];
    let b = heading(PAD, `Stock picks · after ${formatDay(picks.day)} close`, "Next trading day · liquid stocks only · test, not advice");
    parts.push(b.svg);
    let y = b.y;
    for (const list of LISTS) {
        parts.push(text(PAD, y + 36, list.title, { size: 30, weight: 700 }));
        const rows = picks[list.rows] || [];
        const t = table(y + 52, listColumns(list.conf, list.label, hasMoves(rows)), rows);
        parts.push(t.svg);
        y = t.y;
    }
    if (intraday?.long?.length) {
        parts.push(`<rect x="${PAD}" y="${y + 12}" width="${W - 2 * PAD}" height="4" fill="${C.line}"/>`);
        b = heading(y + 24, `Intraday · ${formatDay(intraday.tradeDay)}`, "Evening model · buy 5 / short 5 · enter 9:20, close by 3:14 · about 0.10% cost");
        parts.push(b.svg);
        const t = intradayBlock(b.y, intraday);
        parts.push(t.svg);
        y = t.y;
    }
    parts.push(text(PAD, y + 16, FOOTNOTE, { size: 18, fill: C.muted }));
    return toPng(parts, y + 16 + PAD);
}

/**
 * One PNG per list (Big jump, Steady rise, Positive signal), or per given list.
 * @returns {{key: string, title: string, count: number, png: Buffer}[]}
 */
function renderPicksPngs(picks, lists = LISTS) {
    return lists.map((list) => {
        const rows = picks[list.rows] || [];
        // Say which day the prediction is for (the next session), not when it was made.
        const forDay = formatDay(picks.forDay || picks.day);
        const bar = brandBar(`Prediction for ${forDay}`);
        const b = heading(BAR + 24, list.title, `Prediction for ${forDay} · ${UNIVERSE}`);
        const news = hasNews(rows);
        const t = table(b.y, listColumns(list.conf, list.label, hasMoves(rows), news), rows);
        const f = footer(t.y, [
            "Expected: model's estimate of the next-session move. Likely range: expected move ± the stock's typical daily move (about 2 in 3 sessions fall inside).",
            "Last 1h / 2h: price change in the final one and two hours of the session. Day %: change at the close vs the previous close.",
            news && "News: the biggest headline about the company since the last session (Yahoo Finance, Google News; read by AI). ▲ positive  ▼ negative  ● event due.",
        ].filter(Boolean));
        return { key: list.key, title: list.title, count: rows.length, png: toPng([bar, b.svg, t.svg, f.svg], f.y) };
    });
}

/**
 * One PNG with the intraday picks (morningPicks.service getMorningPicks):
 * buy the top 5 and short the bottom 5 at 9:20, close by 3:14.
 * @param {string} label e.g. "9:20 model (test)" or "Evening model"
 */
function renderIntradayPng(picks, label) {
    const bar = brandBar(`Prediction for ${formatDay(picks.tradeDay)}`);
    const b = heading(BAR + 24, `Intraday Watchlist · ${formatDay(picks.tradeDay)}`, `${label} · ${UNIVERSE} · entry 9:20 IST, exit by 3:14 IST`);
    const t = intradayBlock(b.y, picks);
    const f = footer(t.y - 8, [
        "Model expects: estimated 9:20 to 3:14 move, before about 0.10% trading cost. Open gap: 9:15 open vs the previous close.",
        "Likely range: expected move ± the stock's typical 9:20 to 3:14 move. Last 1h / 2h and Day %: the previous session.",
    ]);
    return toPng([bar, b.svg, t.svg, f.svg], f.y);
}

// Trending: #, stock, company, 1-month %, 1-week %, green sessions, P/E, last close (day %).
function trendingColumns(main, days, upKey) {
    const big = (key) => (r) => [signed(r[key]), key === main ? { size: 26, weight: 700, fill: moveFill(r[key]) } : { fill: moveFill(r[key]) }];
    return [
        colRank,
        colStock,
        { head: "Company", x: 420, anchor: "start", cell: (r) => [(r.company || "").length > 26 ? `${r.company.slice(0, 25)}…` : r.company || "", { size: 22, fill: C.muted }] },
        { head: "1 month", x: 960, anchor: "end", cell: big("monthChange") },
        { head: "1 week", x: 1110, anchor: "end", cell: big("weekChange") },
        { head: "Green days", x: 1290, anchor: "end", cell: (r) => [`${r[upKey]} of ${days}`, { fill: C.ink }] },
        colPe(1400),
        colClose(W - PAD - 8, "Last close (day %)"),
    ];
}

/**
 * One PNG with the trending stocks (trending.js getTrendingStocks): 5 rising
 * steadily for a month, 5 for a week. Price trend only, not a prediction.
 */
function renderTrendingPng(trend, forDay) {
    const bar = brandBar(`Trend up to ${formatDay(trend.day)} close`);
    const parts = [bar];
    let b = heading(BAR + 24, "Trending Stocks · rising steadily", `Price trend up to the ${formatDay(trend.day)} close · ${UNIVERSE}`);
    parts.push(b.svg);
    let y = b.y;
    for (const [title, rows, main, days, upKey] of [
        ["1 month · up most sessions of the last 21, in a steady line", trend.month, "monthChange", 21, "monthUpDays"],
        ["1 week · up at least 4 of the last 5 sessions, near the week's high", trend.week, "weekChange", 5, "weekUpDays"],
    ]) {
        parts.push(text(PAD, y + 36, title, { size: 30, weight: 700 }));
        const t = table(y + 52, trendingColumns(main, days, upKey), rows, "No stock met the conditions.");
        parts.push(t.svg);
        y = t.y;
    }
    const f = footer(y, [
        "1 month: close vs 21 sessions ago, above its 20-day average, 12+ green sessions; ranked by the rise times how straight it was.",
        `1 week: close vs 5 sessions ago. Green days: sessions that closed higher. Not a model prediction${forDay ? ` for ${formatDay(forDay)}` : ""}: past trend only.`,
    ]);
    parts.push(f.svg);
    return toPng(parts, f.y);
}

module.exports = { MOVERS, renderReportPng, renderPicksPngs, renderIntradayPng, renderTrendingPng };
