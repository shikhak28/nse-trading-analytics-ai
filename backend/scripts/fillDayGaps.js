const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "..", "..", ".env"), override: true });

const authService = require("../services/auth.service");
const syncService = require("../services/sync.service");
const db = require("../config/db");

// The normal sync resumes from each symbol's last candle, so a day missed in
// the middle (failed job, expired token that day) is never fetched again.
// This finds NSE symbols whose daily candles skip market days inside the last
// N months and re-fetches that whole window from Kite (saves upsert, so
// existing candles are just overwritten). A "market day" is a day on which
// more than 1000 symbols have a candle. Some gaps are real: a stock that was
// suspended or did not trade has no candle on Kite either.
// Usage: node scripts/fillDayGaps.js [months=6] [--dry-run]
const months = Number(process.argv.find((a) => /^\d+$/.test(a)) || 6);
const dryRun = process.argv.includes("--dry-run");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function gapSymbols() {
    const { rows } = await db.query(
        `WITH d AS (
            SELECT symbol, (candle_timestamp AT TIME ZONE 'Asia/Kolkata')::date AS day
            FROM historical_prices
            WHERE exchange = 'NSE' AND interval = 'day' AND candle_timestamp > now() - make_interval(months => $1)
        ),
        days AS (SELECT day FROM d GROUP BY day HAVING count(*) > 1000),
        span AS (SELECT symbol, min(day) AS f, max(day) AS l, count(*) AS n FROM d GROUP BY symbol)
        SELECT s.symbol, c.instrument_token,
               (SELECT count(*) FROM days WHERE day BETWEEN s.f AND s.l) - s.n AS missing
        FROM span s JOIN companies c ON c.exchange = 'NSE' AND c.symbol = s.symbol
        WHERE (SELECT count(*) FROM days WHERE day BETWEEN s.f AND s.l) > s.n
        ORDER BY missing DESC`,
        [months]
    );
    return rows;
}

(async () => {
    if (!(await authService.loadAccessToken())) {
        console.error("Not authenticated with Zerodha -- log in via the app first.");
        process.exit(1);
    }
    const rows = await gapSymbols();
    const total = rows.reduce((s, r) => s + Number(r.missing), 0);
    console.log(`[fill-gaps] ${rows.length} symbols miss ${total} market days in the last ${months} months`);
    if (dryRun) {
        for (const r of rows.slice(0, 20)) console.log(`  ${r.symbol}: ${r.missing}`);
        process.exit(0);
    }

    const to = new Date();
    const from = new Date();
    from.setMonth(from.getMonth() - months);
    let candles = 0;
    let failed = 0;
    for (const [i, r] of rows.entries()) {
        try {
            candles += await syncService.syncSymbolRange(r.symbol, r.instrument_token, "day", from, to, "NSE");
        } catch (err) {
            failed++;
            console.error(`  ${r.symbol}: ${err.message}`);
        }
        if ((i + 1) % 100 === 0) console.log(`  ${i + 1}/${rows.length} done`);
        await sleep(400); // Kite allows 3 historical calls a second
    }
    const after = await gapSymbols();
    const left = after.reduce((s, r) => s + Number(r.missing), 0);
    console.log(`[fill-gaps] fetched ${candles} candles, ${failed} failed; now ${after.length} symbols miss ${left} days (the rest have no candle on Kite)`);
    process.exit(0);
})().catch((err) => {
    console.error("[fill-gaps] failed:", err.message);
    process.exit(1);
});
