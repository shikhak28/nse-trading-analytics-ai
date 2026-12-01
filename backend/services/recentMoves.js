const db = require("../config/db");

// How much each stock moved in the last 1 and 2 hours of a session, from the
// stored minute candles: last close vs the close 60 and 120 minutes earlier.
// A stock whose minute data stops before 3:00 PM IST that day (sync not
// finished) gets nulls, not a move over the wrong hours.

const pct = (a, b) => (a && b ? Number(((a / b - 1) * 100).toFixed(2)) : null);

/**
 * @param {string[]} symbols NSE symbols
 * @param {string} day IST session date, YYYY-MM-DD
 * @returns {Promise<Map<string, {move1h: number|null, move2h: number|null}>>}
 */
async function getRecentMoves(symbols, day) {
    const out = new Map();
    if (!symbols.length || !day) return out;
    const { rows } = await db.query(
        `WITH m AS (
           SELECT symbol, candle_timestamp AS ts, close::float8 AS close FROM historical_prices
           WHERE interval = 'minute' AND exchange = 'NSE' AND symbol = ANY($1)
             AND candle_timestamp >= $2::date - interval '330 minutes'
             AND candle_timestamp <  $2::date + interval '1 day' - interval '330 minutes'
         ), last AS (
           SELECT DISTINCT ON (symbol) symbol, ts, close FROM m ORDER BY symbol, ts DESC
         )
         SELECT l.symbol, l.close,
                (l.ts + interval '330 minutes')::time >= '15:00' AS complete,
                (SELECT m.close FROM m WHERE m.symbol = l.symbol AND m.ts <= l.ts - interval '60 minutes' ORDER BY m.ts DESC LIMIT 1) AS c1,
                (SELECT m.close FROM m WHERE m.symbol = l.symbol AND m.ts <= l.ts - interval '120 minutes' ORDER BY m.ts DESC LIMIT 1) AS c2
         FROM last l`,
        [symbols, day]
    );
    for (const r of rows) {
        out.set(r.symbol, r.complete ? { move1h: pct(r.close, r.c1), move2h: pct(r.close, r.c2) } : { move1h: null, move2h: null });
    }
    return out;
}

/** Adds move1h / move2h to each row (rows with a `symbol`), in place. */
async function addRecentMoves(rows, day) {
    const moves = await getRecentMoves([...new Set(rows.map((r) => r.symbol))], day);
    for (const r of rows) Object.assign(r, moves.get(r.symbol) || { move1h: null, move2h: null });
    return rows;
}

/**
 * Adds dayChange (% move of the last session, close vs the close before) to
 * each row, from the daily candles up to IST date `day`, in place.
 */
async function addDayChange(rows, day) {
    const symbols = [...new Set(rows.map((r) => r.symbol))];
    if (!symbols.length || !day) return rows;
    const { rows: found } = await db.query(
        `SELECT symbol, (array_agg(close::float8 ORDER BY candle_timestamp DESC))[1:2] AS closes
         FROM historical_prices
         WHERE interval = 'day' AND exchange = 'NSE' AND symbol = ANY($1)
           AND candle_timestamp >= $2::date - interval '15 days'
           AND (candle_timestamp + interval '330 minutes')::date <= $2::date
         GROUP BY symbol`,
        [symbols, day]
    );
    const bySymbol = new Map(found.map((r) => [r.symbol, r.closes]));
    for (const r of rows) {
        const [last, prev] = bySymbol.get(r.symbol) || [];
        r.dayChange = pct(last, prev);
    }
    return rows;
}

module.exports = { getRecentMoves, addRecentMoves, addDayChange };
