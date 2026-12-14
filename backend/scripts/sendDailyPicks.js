// Sends the pick images (one per list) on WhatsApp, once per prediction day.
//   node scripts/sendDailyPicks.js              on a trading-day morning: the previous evening's picks, if not sent yet
//   node scripts/sendDailyPicks.js --day 2026-11-27 --force
//   node scripts/sendDailyPicks.js --dry-run    only write the PNG
//   node scripts/sendDailyPicks.js --day 2026-11-30 --to 8210xxxxxxxx   test send to one number
//   ... --to 8210xxxxxxxx --trending   test send including the trending image
//   ... --to 8210xxxxxxxx --movers     test send of the Biggest Expected Movers image only
//   node scripts/sendDailyPicks.js --evening   right after the evening pipeline:
//                                              today's picks to WHATSAPP_EVENING_TO
// Recipients (in .env, comma-separated numbers with country code):
//   WHATSAPP_TO          the list images, in the morning
//   WHATSAPP_MOVERS_TO   only the Biggest Expected Movers image, in the morning
//   WHATSAPP_TRENDING_TO also a trending-stocks image, in the morning
//   WHATSAPP_EVENING_TO  the list images as soon as the evening prediction is made
// Run from cron at 11:00 KST / 7:30 AM IST on weekdays, before the market
// opens (see deploy/training-cron.txt).
const fs = require("fs");
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "..", "..", ".env"), override: true });
const db = require("../config/db");
const { getDailyPicks, pipelineDone } = require("../services/dailyPicks.service");
const { MOVERS, renderPicksPngs, renderTrendingPng } = require("../services/picksImage");
const { getTrendingStocks } = require("../services/trending");
const { nextTradingDay } = require("../services/morningPicks.service");
const { addRecentMoves, addDayChange } = require("../services/recentMoves");
const { addValuation } = require("../services/valuation");
const { addNews } = require("../services/news");

const OUT_DIR = path.resolve(__dirname, "..", "daily-picks");

function arg(name) {
    const i = process.argv.indexOf(name);
    return i === -1 ? undefined : process.argv[i + 1];
}

// Is `date` (YYYY-MM-DD) an NSE trading day? Weekends and shared/nse_holidays.json.
function isTradingDay(date) {
    const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
    if (dow === 0 || dow === 6) return false;
    const holidays = JSON.parse(fs.readFileSync(path.resolve(__dirname, "..", "..", "shared", "nse_holidays.json"), "utf8"));
    return !(holidays[date.slice(0, 4)] || []).includes(date);
}

// The newest prediction day before today: the morning run sends the
// predictions made the previous trading evening, for today's session.
// With `sameDay`, today's own (the evening run, right after rank.py).
async function latestPredictionDay(today, sameDay = false) {
    const { rows } = await db.query(`SELECT max(ranking_date)::text AS day FROM daily_rankings WHERE ranking_date ${sameDay ? "<=" : "<"} $1::date`, [today]);
    return rows[0].day;
}

async function main() {
    const today = new Date().toISOString().slice(0, 10);
    const evening = process.argv.includes("--evening");
    if (!arg("--day") && !isTradingDay(today)) return; // no session today, nothing to send
    const day = arg("--day") || (await latestPredictionDay(today, evening));
    if (!day) return;
    if (evening && !arg("--day") && day !== today) return; // tonight's prediction is not made yet
    const dryRun = process.argv.includes("--dry-run");
    const force = process.argv.includes("--force");
    const marker = path.join(OUT_DIR, `${day}${evening ? ".evening" : ""}.sent`);

    if (!dryRun && !force && !process.argv.includes("--to") && fs.existsSync(marker)) return;
    if (!(await pipelineDone(day))) {
        if (dryRun || force) console.log(`No finished predictions for ${day}.`);
        return;
    }

    const picks = await getDailyPicks({ day, n: 5 });
    picks.forDay = nextTradingDay(day); // the session the prediction is for
    const listRows = [...new Set([...picks.up4, ...picks.up2, ...picks.positive, ...picks.movers])];
    await addRecentMoves(listRows, day);
    await addDayChange(listRows, day);
    await addValuation(listRows).catch((err) => console.error(`[daily-picks] no P/E: ${err.message}`));
    await addNews(listRows, picks.forDay, day).catch((err) => console.error(`[daily-picks] no news: ${err.message}`));
    // One image per list; whatsapp.js leaves a gap between them. The intraday
    // lists go out at 13:25 KST with the 9:20 prices (sendMorningPicks.js).
    const images = renderPicksPngs(picks);
    const [moversImg] = renderPicksPngs(picks, [MOVERS]);
    fs.mkdirSync(OUT_DIR, { recursive: true });
    for (const img of [...images, moversImg]) fs.writeFileSync(path.join(OUT_DIR, `${day}-${img.key}.png`), img.png);
    console.log(`[daily-picks] ${day}: wrote ${images.map((i) => `${i.key}=${i.count}`).join(", ")} in ${OUT_DIR}`);

    // WHATSAPP_MOVERS_TO numbers get the movers image and nothing else, even if
    // they are also listed in another WHATSAPP_* setting.
    const digits = (x) => x.replace(/\D/g, "");
    const moversOnly = new Set((process.env.WHATSAPP_MOVERS_TO || "").split(",").map(digits).filter(Boolean));
    const list = (s) => (s || "").split(",").map((x) => x.trim()).filter((x) => x && !moversOnly.has(digits(x)));
    const trendingTo = list(process.env.WHATSAPP_TRENDING_TO);
    let trendingPng = null;
    if (!evening && (trendingTo.length || dryRun) || process.argv.includes("--trending")) {
        try {
            const trend = await getTrendingStocks({ day, n: 5 });
            await addValuation([...trend.month, ...trend.week]).catch(() => {});
            trendingPng = renderTrendingPng(trend, picks.forDay);
            fs.writeFileSync(path.join(OUT_DIR, `${day}-trending.png`), trendingPng);
            console.log(`[daily-picks] ${day}: trending month=${trend.month.map((s) => s.symbol).join(",")} week=${trend.week.map((s) => s.symbol).join(",")}`);
        } catch (err) {
            console.error(`[daily-picks] no trending image: ${err.message}`);
        }
    }
    if (dryRun) return;

    // --to 8210...: a test send to that number only, without the "sent" marker.
    const testTo = process.argv.includes("--to") ? process.argv[process.argv.indexOf("--to") + 1] : null;
    const testMovers = process.argv.includes("--movers");
    const numbers = testTo ? (testMovers ? [] : [testTo]) : list(evening ? process.env.WHATSAPP_EVENING_TO : process.env.WHATSAPP_TO);
    const moversTo = testTo ? (testMovers ? [testTo] : []) : evening ? [] : [...moversOnly];
    if (!numbers.length && !moversTo.length) {
        console.log(`[daily-picks] ${day}: no recipients (${evening ? "WHATSAPP_EVENING_TO" : "WHATSAPP_TO / WHATSAPP_MOVERS_TO"} not set in .env)`);
        return;
    }
    const { sendImages } = require("../services/whatsapp");
    const forDayText = new Date(`${picks.forDay}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
    const caption = (img) => `${img.title} · prediction for ${forDayText}`;
    // A list with no stock that day (often Positive Signal) is not sent at all.
    const messages = images.filter((img) => img.count > 0).map((img) => ({ png: img.png, caption: caption(img) }));
    const moversMsgs = moversImg.count > 0 ? [{ png: moversImg.png, caption: caption(moversImg) }] : [];
    const sent = [];
    const failed = [];
    for (const [to, msgs] of [[numbers, messages], [moversTo, moversMsgs]]) {
        if (!to.length || !msgs.length) continue;
        const r = await sendImages(to, msgs);
        sent.push(...r.sent);
        failed.push(...r.failed);
    }
    // The trending image, to its own recipients (or the test number with --trending), after the picks.
    const trendNumbers = testTo ? (process.argv.includes("--trending") ? [testTo] : []) : trendingTo;
    if (trendingPng && trendNumbers.length) {
        const r = await sendImages(trendNumbers, [{ png: trendingPng, caption: `Trending stocks · price trend up to ${day} close (not a prediction)` }]);
        for (const f of r.failed) console.error(`[daily-picks] ${day}: trending image not sent to ${f.number}: ${f.error}`);
        console.log(`[daily-picks] ${day}: trending image sent to ${r.sent.length} number(s)`);
    }
    if (!testTo) fs.writeFileSync(marker, `${new Date().toISOString()} sent=${sent.join(",")} failed=${failed.map((f) => f.number).join(",")}\n`);
    for (const f of failed) console.error(`[daily-picks] ${day}: could not send to ${f.number}: ${f.error}`);
    console.log(`[daily-picks] ${day}${evening ? " (evening)" : ""}: sent to ${sent.length} number(s): ${sent.join(",")}`);
}

main()
    .then(() => db.end?.())
    .then(() => process.exit(0))
    .catch((err) => {
        console.error(`[daily-picks] failed: ${err.message}`);
        process.exit(1);
    });
