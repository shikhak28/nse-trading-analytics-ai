const db = require("../config/db");

// The one news item to show next to each pick: a corporate event due on the
// session the prediction is for (from the uploaded NSE calendar), else the
// biggest headline about the company from the close before the prediction
// day's session to the open the prediction is for, weekends included
// (stock_news, filled by training/fetch_news.py and labelled by Gemini).
// Headlines that only report a price move, sector news and ones not mainly
// about the company are left out.

const LABELS = {
    results: "Results",
    order: "Order win",
    rating: "Broker view",
    corporate_action: "Corp action",
    fund_raising: "Stake/funds",
    management: "Management",
    legal: "Legal/reg",
    deal: "Deal/JV",
    other: "News",
};

/**
 * Adds `news` = { label, sentiment, title } (or null) to each row, in place.
 * @param {object[]} rows rows with a `symbol`
 * @param {string} forDay IST date of the session the prediction is for
 * @param {string} day IST date the prediction was made (after that day's close)
 */
async function addNews(rows, forDay, day) {
    const symbols = [...new Set(rows.map((r) => r.symbol))];
    for (const r of rows) r.news = null;
    if (!symbols.length || !forDay || !day) return rows;

    const [{ rows: heads }, { rows: events }] = await Promise.all([
        db.query(
            `SELECT DISTINCT ON (symbol) symbol, event_type, sentiment, title
             FROM stock_news
             WHERE exchange = 'NSE' AND symbol = ANY($1) AND relevant
               AND event_type NOT IN ('price_move', 'sector')
               AND published_at <  $2::date + interval '225 minutes'   -- 9:15 IST on forDay
               AND published_at >= ($3::date - 1) + interval '600 minutes' -- 15:30 IST the day before the prediction day
             ORDER BY symbol, impact DESC, (sentiment <> 'neutral') DESC, published_at DESC`,
            [symbols, forDay, day]
        ),
        db.query(
            `SELECT DISTINCT ON (symbol) symbol, purpose, is_results
             FROM corporate_events
             WHERE exchange = 'NSE' AND symbol = ANY($1) AND event_date = $2::date
             ORDER BY symbol, is_results DESC`,
            [symbols, forDay]
        ),
    ]);
    const bySymbol = new Map(heads.map((h) => [h.symbol, { label: LABELS[h.event_type] || "News", sentiment: h.sentiment, title: h.title }]));
    for (const e of events) {
        bySymbol.set(e.symbol, { label: e.is_results ? "Results due" : "Event due", sentiment: "event", title: e.purpose });
    }
    for (const r of rows) r.news = bySymbol.get(r.symbol) || null;
    return rows;
}

module.exports = { addNews };
