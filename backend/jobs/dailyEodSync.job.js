const db = require("../config/db");
const { enqueueSymbolSync, historicalSyncQueue } = require("../queues");
const { syncIndices } = require("../services/indexSync.service");

/**
 * Runs after market close (NSE and BSE both close 15:30 IST): enqueue a
 * resumable historical-sync job for every company already tracked in the
 * DB, across every exchange, for both day and minute candles. There's no
 * separate "watchlist" concept yet, so the tracked set is simply whatever's
 * in `companies` -- populated either by a manual sync or by
 * instrument-master-refresh. The historical-sync worker's shared rate
 * limiter (3 req/sec, see historicalWorker.js) keeps this within Kite's historical-data
 * limit regardless of how many exchange/interval combinations pile up
 * together.
 */
async function processDailyEodSync() {
    // BullMQ silently skips adding a jobId that still exists, and the queue
    // keeps the last 200 completed / 500 failed jobs. Left in place, the
    // previous run's last ~100 symbols (W-Z) never synced again.
    await historicalSyncQueue.clean(0, 0, "completed");
    await historicalSyncQueue.clean(0, 0, "failed");

    const result = await db.query(`SELECT exchange, symbol FROM companies ORDER BY exchange ASC, symbol ASC`);

    for (const row of result.rows) {
        await enqueueSymbolSync(row.symbol, "day", row.exchange);
        await enqueueSymbolSync(row.symbol, "minute", row.exchange);
    }

    console.log(`[daily-eod-sync] enqueued ${result.rows.length} symbols (day + minute)`);

    // Only 3 index series -- fetched inline, never blocks the stock sync.
    try {
        await syncIndices();
    } catch (err) {
        console.error(`[daily-eod-sync] index sync failed: ${err.message}`);
    }
    return { enqueued: result.rows.length };
}

module.exports = { processDailyEodSync };
