const fs = require("fs");
const path = require("path");
const db = require("../config/db");
const { getPriceGroupStocks } = require("./prediction.service");
const { getDailyPicks } = require("./dailyPicks.service");
const { nextTradingDay } = require("./morningPicks.service");

// The daily News Report: a news score per liquid stock from its headlines
// (stock_news, labelled by Gemini in training/fetch_news.py), set against the
// model's view. A test: the model does not use news yet; after a few months
// of data we check whether "news supports" picks really did better.
//
// News score = the impacts (1 small .. 3 big) of the company's 3 biggest
// positive headlines minus those of its 3 biggest negative ones, so -9..+9:
// one story repeated by ten outlets does not count ten times. Headlines that
// only report a price move, sector news and ones not mainly about the
// company are left out. Window: from the close before the prediction day's
// session (15:30 IST the day before) to the open the prediction is for
// (9:15 IST), so weekends are covered.

const isFund = (s) => /\bETF\b|BEES\b/i.test(`${s.company_name || ""} ${s.symbol}`);
const pct = (v) => (v == null ? null : Number((Number(v) * 100).toFixed(2)));
const TOP_N = 5;
const PICKS_N = 20; // picks per list on the News Report's "news on our top picks"
const PER_SIDE = 3; // headlines counted per side in the news score
const SENT_DIR = path.resolve(__dirname, "..", "daily-picks");

/** [from, to) of the news window as SQL timestamps for prediction day `day`. */
function newsWindowSql() {
    return `n.published_at >= ($1::date - 1) + interval '600 minutes'   -- 15:30 IST the day before
        AND n.published_at <  $2::date + interval '225 minutes'          -- 9:15 IST on forDay`;
}

async function newsBySymbol(day, forDay) {
    const { rows } = await db.query(
        `SELECT n.symbol, n.title, n.url, n.publisher, n.sentiment, n.event_type, n.impact, n.published_at
         FROM stock_news n
         WHERE n.exchange = 'NSE' AND n.relevant AND n.event_type NOT IN ('price_move', 'sector')
           AND ${newsWindowSql()}
         ORDER BY n.symbol, n.impact DESC, n.published_at DESC`,
        [day, forDay]
    );
    const out = new Map();
    for (const r of rows) {
        let s = out.get(r.symbol);
        if (!s) out.set(r.symbol, (s = { score: 0, positive: 0, negative: 0, neutral: 0, headlines: [] }));
        // Rows come biggest impact first, so the first PER_SIDE of a side are its biggest.
        if (r.sentiment === "positive" && s.positive < PER_SIDE) s.score += r.impact;
        if (r.sentiment === "negative" && s.negative < PER_SIDE) s.score -= r.impact;
        s[r.sentiment] += 1;
        if (s.headlines.length < 4) {
            s.headlines.push({
                title: r.title,
                url: r.url,
                publisher: r.publisher,
                sentiment: r.sentiment,
                eventType: r.event_type,
                impact: r.impact,
                publishedAt: r.published_at,
            });
        }
    }
    return out;
}

// Model direction. The expected move is below zero for most stocks most days,
// so it is read relative to the other liquid stocks: top third "up", bottom
// third "down", the middle no view. Stocks on the pick lists are "up".
function viewFor(liquid) {
    const sorted = liquid.map((s) => s.expected_return).filter((v) => v != null).sort((a, b) => a - b);
    const low = sorted[Math.floor(sorted.length / 3)];
    const high = sorted[Math.floor((2 * sorted.length) / 3)];
    return (stock, inUpList) => {
        if (inUpList || stock?.signal === "positive") return "up";
        const v = stock?.expected_return;
        if (v == null || !sorted.length) return null;
        if (v >= high) return "up";
        if (v <= low) return "down";
        return null;
    };
}

function support(score, view) {
    if (!score || !view) return null;
    return (score > 0) === (view === "up") ? "supports" : "against";
}

function withNews(row, news, view) {
    const n = news.get(row.symbol);
    return {
        ...row,
        modelView: view,
        newsScore: n ? n.score : null,
        newsCounts: n ? { positive: n.positive, negative: n.negative, neutral: n.neutral } : null,
        headlines: n ? n.headlines : [],
        support: support(n?.score, view),
    };
}

async function reportDays() {
    const { rows } = await db.query(
        `SELECT DISTINCT ranking_date::text AS day FROM daily_rankings
         WHERE ranking_date >= current_date - 60 ORDER BY 1 DESC LIMIT 30`
    );
    return rows.map((r) => r.day);
}

/**
 * @param {{day?: string}} opts prediction day (IST, YYYY-MM-DD); default the newest
 */
async function getNewsReport({ day } = {}) {
    const days = await reportDays();
    day = day || days[0];
    if (!day) return { day: null, days };
    const forDay = nextTradingDay(day);

    const [stocks, news, picks, meta] = await Promise.all([
        getPriceGroupStocks({ date: day }),
        newsBySymbol(day, forDay),
        getDailyPicks({ day, n: PICKS_N }),
        db.query(
            `SELECT count(*)::int AS headlines, count(*) FILTER (WHERE n.relevant)::int AS relevant,
                    count(DISTINCT n.symbol) FILTER (WHERE n.relevant AND n.event_type NOT IN ('price_move', 'sector'))::int AS stocks_with_news,
                    max(n.fetched_at) AS last_fetch
             FROM stock_news n WHERE ${newsWindowSql()}`,
            [day, forDay]
        ),
    ]);
    const liquid = stocks.filter((s) => s.liquid && !isFund(s));
    const bySymbol = new Map(liquid.map((s) => [s.symbol, s]));
    const modelView = viewFor(liquid);

    const lists = {};
    for (const [key, rows] of [["up4", picks.up4], ["up2", picks.up2], ["positive", picks.positive]]) {
        lists[key] = rows.map((r, i) => withNews({ rank: i + 1, ...r }, news, modelView(bySymbol.get(r.symbol), true)));
    }

    const scored = liquid
        .filter((s) => news.has(s.symbol))
        .map((s) =>
            withNews(
                {
                    symbol: s.symbol,
                    company: s.company_name,
                    expected: pct(s.expected_return),
                    chanceUp2: pct(s.chance_up),
                    signal: s.signal,
                    lastClose: s.last_close,
                },
                news,
                modelView(s, false)
            )
        );
    const best = scored.filter((s) => s.newsScore > 0).sort((a, b) => b.newsScore - a.newsScore || b.newsCounts.positive - a.newsCounts.positive);
    const worst = scored.filter((s) => s.newsScore < 0).sort((a, b) => a.newsScore - b.newsScore || b.newsCounts.negative - a.newsCounts.negative);

    const m = meta.rows[0];
    return {
        day,
        forDay,
        days,
        liquidCount: liquid.length,
        coverage: {
            headlines: m.headlines,
            relevant: m.relevant,
            stocksWithNews: m.stocks_with_news,
            lastFetch: m.last_fetch,
        },
        whatsappSent: fs.existsSync(path.join(SENT_DIR, `${day}.sent`)),
        lists,
        bestNews: best.slice(0, TOP_N),
        worstNews: worst.slice(0, TOP_N),
        supportCounts: {
            supports: Object.values(lists).flat().filter((r) => r.support === "supports").length,
            against: Object.values(lists).flat().filter((r) => r.support === "against").length,
        },
    };
}

/**
 * Every liquid company's news for one IST day, ranked by news score.
 * Window: 15:30 IST the day before `day` to 15:30 IST on `day` (a trading
 * session's close to the next close), so overnight news counts for the
 * morning it moves.
 * @param {{day?: string}} opts IST date, YYYY-MM-DD; default the newest day with news
 */
async function getNewsRanking({ day } = {}) {
    const { rows: dayRows } = await db.query(
        `SELECT DISTINCT ((published_at + interval '330 minutes' + interval '510 minutes')::date)::text AS day
         FROM stock_news WHERE published_at >= now() - interval '21 days' ORDER BY 1 DESC LIMIT 14`
    );
    const days = dayRows.map((r) => r.day);
    day = day || days[0];
    if (!day) return { day: null, days, rows: [] };

    const [{ rows }, { rows: liquidRows }, { rows: metaRows }] = await Promise.all([
        db.query(
            `SELECT n.symbol, COALESCE(v.long_name, c.company_name) AS company, c.sector,
                    n.title, n.url, n.publisher, n.sentiment, n.event_type, n.impact, n.published_at
             FROM stock_news n
             LEFT JOIN stock_valuation v ON v.exchange = n.exchange AND v.symbol = n.symbol
             LEFT JOIN companies c ON c.exchange = n.exchange AND c.symbol = n.symbol
             WHERE n.exchange = 'NSE' AND n.relevant AND n.event_type NOT IN ('price_move', 'sector')
               AND n.published_at >= ($1::date - 1) + interval '600 minutes'
               AND n.published_at <  $1::date + interval '600 minutes'
             ORDER BY n.symbol, n.impact DESC, n.published_at DESC`,
            [day]
        ),
        db.query(
            `SELECT count(*)::int AS n FROM (
               SELECT symbol FROM historical_prices
               WHERE exchange = 'NSE' AND interval = 'day' AND candle_timestamp >= now() - interval '30 days'
               GROUP BY symbol HAVING avg(close * volume) >= 2e8
             ) x`
        ),
        db.query(
            `SELECT count(*)::int AS headlines, count(*) FILTER (WHERE relevant)::int AS relevant, max(fetched_at) AS last_fetch
             FROM stock_news
             WHERE published_at >= ($1::date - 1) + interval '600 minutes' AND published_at < $1::date + interval '600 minutes'`,
            [day]
        ),
    ]);

    const bySymbol = new Map();
    for (const r of rows) {
        let s = bySymbol.get(r.symbol);
        if (!s) {
            s = { symbol: r.symbol, company: r.company, sector: r.sector, score: 0, positive: 0, negative: 0, neutral: 0, events: {}, headlines: [] };
            bySymbol.set(r.symbol, s);
        }
        if (r.sentiment === "positive" && s.positive < PER_SIDE) s.score += r.impact;
        if (r.sentiment === "negative" && s.negative < PER_SIDE) s.score -= r.impact;
        s[r.sentiment] += 1;
        s.events[r.event_type] = (s.events[r.event_type] || 0) + 1;
        if (s.headlines.length < 6) {
            s.headlines.push({ title: r.title, url: r.url, publisher: r.publisher, sentiment: r.sentiment, eventType: r.event_type, impact: r.impact, publishedAt: r.published_at });
        }
    }
    // Model view from the predictions made after this day's close (for the
    // next session): the news in this window came out before them. None
    // until the evening run has finished.
    const stocks = (await getPriceGroupStocks({ date: day })).filter((s) => s.liquid && !isFund(s));
    const modelView = stocks.length ? viewFor(stocks) : null;
    const modelBySymbol = new Map(stocks.map((s) => [s.symbol, s]));

    const ranked = [...bySymbol.values()]
        .map((s) => ({
            ...s,
            total: s.positive + s.negative + s.neutral,
            // The event type with the most headlines, ties to the bigger story (rows are impact-ordered).
            mainEvent: Object.entries(s.events).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null,
            ...modelFields(s, modelView, modelBySymbol),
        }))
        .sort((a, b) => b.score - a.score || b.total - a.total || a.symbol.localeCompare(b.symbol))
        .map((s, i) => ({ rank: i + 1, ...s }));

    const m = metaRows[0];
    return {
        day,
        days,
        prediction: stocks.length ? { madeOn: day, forDay: nextTradingDay(day) } : null,
        supportCounts: {
            supports: ranked.filter((r) => r.support === "supports").length,
            against: ranked.filter((r) => r.support === "against").length,
        },
        window: { from: `${prevDay(day)} 15:30 IST`, to: `${day} 15:30 IST` },
        liquidCount: liquidRows[0].n,
        coverage: { headlines: m.headlines, relevant: m.relevant, companies: ranked.length, lastFetch: m.last_fetch },
        rows: ranked,
    };
}

function modelFields(s, modelView, modelBySymbol) {
    if (!modelView) return { modelView: null, expected: null, chanceUp2: null, support: null };
    const stock = modelBySymbol.get(s.symbol);
    const view = stock ? modelView(stock, false) : null;
    return {
        modelView: view,
        expected: pct(stock?.expected_return),
        chanceUp2: pct(stock?.chance_up),
        support: support(s.score, view),
    };
}

function prevDay(iso) {
    const d = new Date(`${iso}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
}

module.exports = { getNewsReport, getNewsRanking };
