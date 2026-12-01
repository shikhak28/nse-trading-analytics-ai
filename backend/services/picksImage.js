const { Resvg } = require("@resvg/resvg-js");

// Draws the pick lists as PNGs that read well on a phone, for the daily
// WhatsApp messages. Everything for one message goes in ONE picture: with
// several images in a row, phones often show only the first and leave the
// rest on "Waiting for this message".

const W = 1500;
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
function table(y, cols, rows, empty = "No stock passed today.") {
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

// Next-day lists: #, stock, chance, expected, P/E, likely range, last 1h / 2h, last close.
function listColumns(confKey, confLabel, showMoves = true) {
    return [
        colRank,
        colStock,
        { head: confLabel, x: 560, anchor: "end", cell: (r) => [`${r[confKey].toFixed(1)}%`, { size: 26, weight: 700, fill: C.accent }] },
        { head: "Expected", x: 700, anchor: "end", cell: (r) => [signed(r.expected), { fill: moveFill(r.expected) }] },
        colPe(810),
        colRange(1020),
        showMoves && colMoves(1250),
        { head: "Last close", x: W - PAD - 8, anchor: "end", cell: (r) => [money(r.lastClose), { fill: C.muted }] },
    ];
}

const LISTS = [
    { key: "big-jump", title: "Big jump: likely to rise 4% or more", rows: "up4", conf: "chanceUp4", label: "Chance 4%+" },
    { key: "steady", title: "Steady rise: likely to rise 2% to 4%", rows: "up2", conf: "chanceBand", label: "Chance 2-4%" },
    { key: "positive", title: "Positive signal", rows: "positive", conf: "chanceUp2", label: "Chance 2%+" },
];

// Intraday: #, stock, model expects, open gap (after 9:15), P/E, likely range, last 1h / 2h, price.
function intradayColumns(priceKey, priceLabel, showMoves = true, showGap = false) {
    return [
        colRank,
        colStock,
        { head: "Model expects", x: 600, anchor: "end", cell: (r) => [signed(r.expected), { size: 26, weight: 700, fill: moveFill(r.expected) }] },
        showGap && { head: "Open gap", x: 740, anchor: "end", cell: (r) => [signed(r.openGap), { fill: moveFill(r.openGap) }] },
        colPe(showGap ? 840 : 720),
        colRange(showGap ? 1040 : 940),
        showMoves && colMoves(showGap ? 1250 : 1200),
        { head: priceLabel, x: W - PAD - 8, anchor: "end", cell: (r) => [money(r[priceKey]), { fill: C.muted }] },
    ];
}

function intradayBlock(y, picks) {
    const out = [];
    // Before 9:20 (the morning report) there is no 9:20 price yet: show the last close.
    const has920 = [...picks.long, ...picks.short].every((r) => r.entry != null);
    const moves = hasMoves([...picks.long, ...picks.short]);
    const gap = [...picks.long, ...picks.short].some((r) => r.openGap != null);
    const cols = has920 ? intradayColumns("entry", "9:20 price", moves, gap) : intradayColumns("lastClose", "Last close", moves, gap);
    for (const [title, hint, color, rows] of [
        ["Buy", "Expected to rise: buy at 9:20, sell by 3:14", C.up, picks.long],
        ["Short", "Expected to fall: sell at 9:20, buy back by 3:14", C.down, picks.short],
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
 * One PNG per list (Big jump, Steady rise, Positive signal).
 * @returns {{key: string, title: string, count: number, png: Buffer}[]}
 */
function renderPicksPngs(picks) {
    return LISTS.map((list) => {
        const rows = picks[list.rows] || [];
        const b = heading(PAD, list.title, `Next trading day · made after close on ${formatDay(picks.day)} · liquid stocks`);
        const t = table(b.y, listColumns(list.conf, list.label, hasMoves(rows)), rows);
        return { key: list.key, title: list.title, count: rows.length, png: toPng([b.svg, t.svg], t.y + PAD - 24) };
    });
}

/**
 * One PNG with the intraday picks (morningPicks.service getMorningPicks):
 * buy the top 5 and short the bottom 5 at 9:20, close by 3:14.
 * @param {string} label e.g. "9:20 model (test)" or "Evening model"
 */
function renderIntradayPng(picks, label) {
    const b = heading(PAD, `Intraday picks · ${formatDay(picks.tradeDay)}`, `${label} · liquid stocks · enter 9:20, close by 3:14 · test only, not advice`);
    const t = intradayBlock(b.y, picks);
    const note = text(PAD, t.y + 16, "Model expects: guess of the 9:20 to 3:14 move, before ~0.10% cost. Open gap: 9:15 open vs last close. Likely range: ± typical 9:20 to 3:14 move.", { size: 18, fill: C.muted });
    return toPng([b.svg, t.svg, note], t.y + 16 + PAD);
}

module.exports = { renderReportPng, renderPicksPngs, renderIntradayPng };
