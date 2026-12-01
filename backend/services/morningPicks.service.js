const fs = require("fs");
const path = require("path");
const db = require("../config/db");
const { isLiquid } = require("./signal");

// Intraday picks: buy the top N, short the bottom N, enter at 9:20 IST and
// exit at 15:14 IST (intraday_prices). Same universe and cost as
// training/paper_trade.py: liquid, EQ series, no ETFs, 0.10% round trip.
//
// source 'morning': the 9:20 model, made on the trading day itself.
// source 'eod':     the evening model, made the trading day before.
const N = 5;
const COST = 0.001;
const FUND = /\bETF\b|BEES|LIQUID|CASHIETF|GILT/i;
const SOURCES = {
    morning: { horizon: "morning", target: "intraday_return", sameDay: true, strategy: "morning_ls5" },
    eod: { horizon: "eod", target: "eod_return", sameDay: false, strategy: "eod_ls5" },
};

const HOLIDAYS = new Set(
    Object.entries(JSON.parse(fs.readFileSync(path.resolve(__dirname, "..", "..", "shared", "nse_holidays.json"), "utf8")))
        .filter(([key]) => !key.startsWith("_"))
        .flatMap(([, days]) => days)
);
const isTradingDay = (iso) => {
    const dow = new Date(`${iso}T00:00:00Z`).getUTCDay();
    return dow !== 0 && dow !== 6 && !HOLIDAYS.has(iso);
};
function nextTradingDay(iso) {
    const d = new Date(`${iso}T00:00:00Z`);
    do d.setUTCDate(d.getUTCDate() + 1);
    while (!isTradingDay(d.toISOString().slice(0, 10)));
    return d.toISOString().slice(0, 10);
}

const pct = (v) => (v == null ? null : Number((Number(v) * 100).toFixed(2)));

/** IST dates with predictions for this source, newest first (last 60 days). */
async function predictionDays(src) {
    const { rows } = await db.query(
        `SELECT DISTINCT (predicted_at + interval '330 minutes')::date::text AS day FROM predictions
         WHERE horizon = $1 AND target_label = $2 AND predicted_at >= now() - interval '60 days'
         ORDER BY 1 DESC`,
        [src.horizon, src.target]
    );
    return rows.map((r) => r.day);
}

/**
 * The picks for one prediction day: { source, days, day, tradeDay, long, short, dayReturn }.
 * Without `day`, the newest. Without `source`, morning if it has any days, else eod.
 */
async function getMorningPicks({ day, source } = {}) {
    let key = source;
    let days;
    if (!key) {
        days = await predictionDays(SOURCES.morning);
        key = days.length ? "morning" : "eod";
    }
    const src = SOURCES[key];
    if (!src) throw new Error(`unknown source ${source}`);
    if (!days || key !== "morning") days = await predictionDays(src);
    const target = day || days[0];
    if (!target) return { source: key, days, day: null, tradeDay: null, long: [], short: [], dayReturn: null };
    const tradeDay = src.sameDay ? target : nextTradingDay(target);

    const { rows } = await db.query(
        `WITH p AS (
           SELECT DISTINCT ON (exchange, symbol) exchange, symbol, predicted_value::float8 AS score, predicted_at
           FROM predictions
           WHERE horizon = $1 AND target_label = $2 AND (predicted_at + interval '330 minutes')::date = $3::date
           ORDER BY exchange, symbol, predicted_at DESC
         )
         SELECT p.exchange, p.symbol, c.company_name, p.score,
                ip.px_0920::float8 AS entry, ip.px_1514::float8 AS exit, ip.open_0915::float8 AS open_0915,
                (SELECT stddev_samp(h.px_1514 / NULLIF(h.px_0920, 0) - 1)::float8 FROM (
                   SELECT px_0920, px_1514 FROM intraday_prices h2
                   WHERE h2.exchange = p.exchange AND h2.symbol = p.symbol AND h2.trade_date < $4::date
                     AND h2.px_0920 > 0 AND h2.px_1514 > 0
                   ORDER BY h2.trade_date DESC LIMIT 20) h) AS intraday_vol,
                (SELECT hp.close::float8 FROM historical_prices hp
                   WHERE hp.exchange = p.exchange AND hp.symbol = p.symbol AND hp.interval = 'day'
                     AND hp.candle_timestamp <= p.predicted_at
                   ORDER BY hp.candle_timestamp DESC LIMIT 1) AS last_close,
                (SELECT avg(x.close * x.volume)::float8 FROM (
                   SELECT hp.close, hp.volume FROM historical_prices hp
                   WHERE hp.exchange = p.exchange AND hp.symbol = p.symbol AND hp.interval = 'day'
                     AND hp.candle_timestamp <= p.predicted_at AND hp.candle_timestamp >= p.predicted_at - interval '45 days'
                   ORDER BY hp.candle_timestamp DESC LIMIT 20) x) AS avg_traded_value
         FROM p
         JOIN companies c ON c.exchange = p.exchange AND c.symbol = p.symbol AND c.excluded_reason IS NULL
         LEFT JOIN intraday_prices ip ON ip.exchange = p.exchange AND ip.symbol = p.symbol AND ip.trade_date = $4::date`,
        [src.horizon, src.target, target, tradeDay]
    );

    const tradable = rows
        .filter((r) => isLiquid(r) && !r.symbol.includes("-") && !FUND.test(`${r.symbol} ${r.company_name || ""}`))
        .sort((a, b) => b.score - a.score);
    const toPick = (r, side, rank) => {
        const move = r.entry && r.exit ? r.exit / r.entry - 1 : null;
        return {
            rank,
            symbol: r.symbol,
            company: r.company_name,
            expected: pct(r.score),
            // Likely range: expected ± the stock's typical 9:20 -> 3:14 move (last 20 days).
            rangeLow: r.intraday_vol == null ? null : pct(r.score - r.intraday_vol),
            rangeHigh: r.intraday_vol == null ? null : pct(r.score + r.intraday_vol),
            entry: r.entry,
            exit: r.exit,
            lastClose: r.last_close,
            // Gap at the 9:15 open vs the last close, in %.
            openGap: r.open_0915 && r.last_close ? pct(r.open_0915 / r.last_close - 1) : null,
            result: move == null ? null : pct(side * move - COST),
        };
    };
    const long = tradable.slice(0, N).map((r, i) => toPick(r, 1, i + 1));
    const short = tradable.slice(-N).reverse().map((r, i) => toPick(r, -1, i + 1));
    const results = [...long, ...short].map((p) => p.result).filter((v) => v != null);
    const dayReturn = results.length === 2 * N ? Number((results.reduce((a, b) => a + b, 0) / results.length).toFixed(2)) : null;
    return { source: key, days, day: target, tradeDay, universe: tradable.length, long, short, dayReturn, cost: pct(COST) };
}

/** Paper trading totals per strategy and the last 60 trading days. */
async function getPaperTrades() {
    const { rows } = await db.query(
        `SELECT strategy, trade_date::text AS day,
                avg(net_return)::float8 AS day_return,
                avg(net_return) FILTER (WHERE side = 1)::float8 AS long_return,
                avg(net_return) FILTER (WHERE side = -1)::float8 AS short_return,
                count(*)::int AS trades
         FROM paper_trades WHERE trade_date >= now() - interval '120 days'
         GROUP BY strategy, trade_date ORDER BY trade_date DESC`
    );
    const strategies = {};
    for (const r of rows) {
        const s = (strategies[r.strategy] ||= { strategy: r.strategy, days: [] });
        s.days.push({ day: r.day, dayReturn: pct(r.day_return), long: pct(r.long_return), short: pct(r.short_return), trades: r.trades });
    }
    for (const s of Object.values(strategies)) {
        const vals = s.days.map((d) => d.dayReturn);
        s.dayCount = vals.length;
        s.average = Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(3));
        s.total = Number(vals.reduce((a, b) => a + b, 0).toFixed(2));
        s.winningDays = Math.round((100 * vals.filter((v) => v > 0).length) / vals.length);
    }
    return { strategies: Object.values(strategies) };
}

module.exports = { getMorningPicks, getPaperTrades, nextTradingDay, SOURCES };
