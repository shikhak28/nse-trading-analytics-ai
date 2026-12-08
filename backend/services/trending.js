const db = require("../config/db");
const { getPriceGroupStocks } = require("./prediction.service");

// Trending stocks: liquid NSE stocks that have been rising steadily, from the
// daily candles up to a session. Not a model prediction, only the recent
// price trend.
//   1 month (21 sessions): up overall, above the 20-day average, at least
//     12 of 21 sessions green, ranked by the month's rise x how straight the
//     rise was (R² of a straight line through log prices).
//   1 week (5 sessions): at least 4 of 5 sessions green and closing within
//     2% of the week's high, ranked by the week's rise.
// A stock with a one-session move over 20% in the window is left out (a
// circuit, or a split or bonus the candles have not been adjusted for).

const MONTH = 21;
const WEEK = 5;
const MAX_DAY_MOVE = 0.2;
const isFund = (s) => /\bETF\b|BEES\b/i.test(`${s.company_name || ""} ${s.symbol}`);
const pct = (v) => (v == null ? null : Number((v * 100).toFixed(2)));

// R² of a least-squares straight line through ys (x = 0, 1, 2, ...).
function straightness(ys) {
    const n = ys.length;
    const mx = (n - 1) / 2;
    const my = ys.reduce((a, b) => a + b, 0) / n;
    let sxy = 0;
    let sxx = 0;
    let syy = 0;
    ys.forEach((y, x) => {
        sxy += (x - mx) * (y - my);
        sxx += (x - mx) ** 2;
        syy += (y - my) ** 2;
    });
    return syy ? (sxy * sxy) / (sxx * syy) : 0;
}

/**
 * @param {{day: string, n?: number}} opts IST session date (YYYY-MM-DD) the candles end on
 * @returns {Promise<{day: string, month: object[], week: object[]}>}
 */
async function getTrendingStocks({ day, n = 5 }) {
    const stocks = (await getPriceGroupStocks({ date: day })).filter((s) => s.liquid && !isFund(s));
    const names = new Map(stocks.map((s) => [s.symbol, s.company_name]));
    const { rows } = await db.query(
        `SELECT symbol, array_agg(close::float8 ORDER BY candle_timestamp) AS closes
         FROM historical_prices
         WHERE interval = 'day' AND exchange = 'NSE' AND symbol = ANY($1)
           AND candle_timestamp >= $2::date - interval '50 days'
           AND (candle_timestamp + interval '330 minutes')::date <= $2::date
         GROUP BY symbol`,
        [[...names.keys()], day]
    );

    const all = [];
    for (const { symbol, closes } of rows) {
        if (closes.length < MONTH + 1) continue;
        const c = closes.slice(-(MONTH + 1)); // 21 day-to-day moves
        const moves = c.slice(1).map((v, i) => v / c[i] - 1);
        if (moves.some((m) => Math.abs(m) > MAX_DAY_MOVE)) continue;
        const last = c[c.length - 1];
        const week = c.slice(-(WEEK + 1));
        const avg20 = c.slice(-20).reduce((a, b) => a + b, 0) / 20;
        all.push({
            symbol,
            company: names.get(symbol),
            lastClose: last,
            dayChange: pct(moves[moves.length - 1]),
            monthChange: pct(last / c[0] - 1),
            weekChange: pct(last / week[0] - 1),
            monthUpDays: moves.filter((m) => m > 0).length,
            weekUpDays: moves.slice(-WEEK).filter((m) => m > 0).length,
            steadiness: straightness(c.map(Math.log)),
            aboveAvg20: last > avg20,
            nearWeekHigh: last >= 0.98 * Math.max(...week),
        });
    }

    const month = all
        .filter((s) => s.monthChange > 0 && s.aboveAvg20 && s.monthUpDays >= 12)
        .sort((a, b) => b.monthChange * b.steadiness - a.monthChange * a.steadiness)
        .slice(0, n);
    const taken = new Set(month.map((s) => s.symbol));
    const week = all
        .filter((s) => !taken.has(s.symbol) && s.weekChange > 0 && s.weekUpDays >= 4 && s.nearWeekHigh)
        .sort((a, b) => b.weekChange - a.weekChange)
        .slice(0, n);
    const out = (list) => list.map((s, i) => ({ rank: i + 1, ...s, steadiness: Number(s.steadiness.toFixed(2)) }));
    return { day, month: out(month), week: out(week) };
}

module.exports = { getTrendingStocks, MONTH, WEEK };
