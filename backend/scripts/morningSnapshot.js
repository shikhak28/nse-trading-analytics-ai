// At 9:20 IST on a trading day: the official open, the current price and the
// volume so far for every NSE equity, from Kite's quote API, saved to
// intraday_prices (source 'quote') for the morning model
// (training/predict_morning.py). The evening intraday_prices.py run
// overwrites the row from minute candles.
//   node scripts/morningSnapshot.js
// Cron: 03:50 UTC = 9:20 IST, weekdays (see deploy/training-cron.txt).
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "..", "..", ".env"), override: true, quiet: true });
const db = require("../config/db");
const kite = require("../config/kite");
const authService = require("../services/auth.service");

const BATCH = 500; // Kite's quote API limit per call

async function main() {
    const accessToken = await authService.loadAccessToken();
    if (!accessToken) throw new Error("not logged in to Zerodha today; no morning snapshot");
    kite.setAccessToken(accessToken);

    const { rows } = await db.query(
        `SELECT symbol FROM companies WHERE exchange = 'NSE' AND excluded_reason IS NULL AND symbol NOT LIKE '%-%'`
    );
    const keys = rows.map((r) => `NSE:${r.symbol}`);
    // IST date: 9:20 IST is 03:50 UTC, the same calendar day.
    const today = new Date().toISOString().slice(0, 10);
    let saved = 0;

    for (let i = 0; i < keys.length; i += BATCH) {
        const quotes = await kite.getQuote(keys.slice(i, i + BATCH));
        const values = [];
        const params = [];
        for (const [key, q] of Object.entries(quotes)) {
            if (!q?.ohlc?.open || !q.last_price) continue; // not traded yet this morning
            params.push(key.slice(4), today, q.ohlc.open, q.last_price, q.volume ?? null);
            const n = params.length;
            values.push(`('NSE', $${n - 4}, $${n - 3}, $${n - 2}, $${n - 1}, $${n}, 'quote', now())`);
        }
        if (values.length) {
            await db.query(
                `INSERT INTO intraday_prices (exchange, symbol, trade_date, open_0915, px_0920, volume_0915_0920, source, updated_at)
                 VALUES ${values.join(",")}
                 ON CONFLICT (exchange, symbol, trade_date) DO UPDATE SET
                     open_0915 = EXCLUDED.open_0915, px_0920 = EXCLUDED.px_0920,
                     volume_0915_0920 = EXCLUDED.volume_0915_0920, source = 'quote', updated_at = now()`,
                params
            );
            saved += values.length;
        }
        if (i + BATCH < keys.length) await new Promise((r) => setTimeout(r, 1100)); // quote API: 1 call/second
    }
    console.log(`[morning-snapshot] ${today}: saved ${saved} of ${keys.length} stocks`);
}

main()
    .then(() => db.end?.())
    .then(() => process.exit(0))
    .catch((err) => {
        console.error(`[morning-snapshot] failed: ${err.message}`);
        process.exit(1);
    });
