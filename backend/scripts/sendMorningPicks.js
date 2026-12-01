// Sends today's intraday picks (buy top 5, short bottom 5) from the evening
// model, with today's 9:20 prices, on WhatsApp at 13:25 KST / 9:55 IST as one
// image, once a day.
//   node scripts/sendMorningPicks.js
//   node scripts/sendMorningPicks.js --dry-run   only print the message
// Recipients: WHATSAPP_TO in .env, as for sendDailyPicks.js.
const fs = require("fs");
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "..", "..", ".env"), override: true, quiet: true });
const db = require("../config/db");
const { getMorningPicks } = require("../services/morningPicks.service");
const { renderIntradayPng } = require("../services/picksImage");
const { addValuation } = require("../services/valuation");
const { addRecentMoves, addDayChange } = require("../services/recentMoves");

const OUT_DIR = path.resolve(__dirname, "..", "daily-picks");
const SITE = "https://stockml.duckdns.org/morning-picks";

function format(picks) {
    const line = (p) => `${p.rank}. ${p.symbol}  (model ${p.expected >= 0 ? "+" : ""}${p.expected.toFixed(2)}%)`;
    return [
        `*Intraday picks, ${picks.tradeDay}* (test only)`,
        "",
        "*Buy* (sell by 3:14):",
        ...picks.long.map(line),
        "",
        "*Short* (buy back by 3:14):",
        ...picks.short.map(line),
        "",
        `Liquid stocks only. New model, no track record yet: not advice.`,
        SITE,
    ].join("\n");
}

async function main() {
    const today = new Date().toISOString().slice(0, 10); // 9:2x IST is the same UTC date
    const dryRun = process.argv.includes("--dry-run");
    const marker = path.join(OUT_DIR, `${today}.morning.sent`);
    if (!dryRun && !process.argv.includes("--to") && fs.existsSync(marker)) return;

    // Today's intraday list from the evening model (made last evening after
    // the close), with today's 9:20 prices. The 9:20 model's list stays on the
    // website only (Morning Picks page) while it is a test.
    const images = [];
    const evening = await getMorningPicks({ source: "eod" });
    const prevSession = evening.tradeDay === today ? evening.day : null; // for the last 1h / 2h moves
    for (const [picks, label, key] of [
        [evening.tradeDay === today ? evening : null, "Model: evening close", "evening"],
    ]) {
        if (!picks || !picks.long.length) continue;
        const rows = [...picks.long, ...picks.short];
        if (prevSession) await addRecentMoves(rows, prevSession).catch(() => {});
        if (prevSession) await addDayChange(rows, prevSession).catch(() => {});
        await addValuation(rows).catch(() => {});
        images.push({ key, label, picks, png: renderIntradayPng(picks, label) });
    }
    if (!images.length) {
        console.log(`[morning-picks] no intraday picks for ${today}`);
        return;
    }
    fs.mkdirSync(OUT_DIR, { recursive: true });
    for (const img of images) fs.writeFileSync(path.join(OUT_DIR, `${today}-intraday-${img.key}.png`), img.png);
    if (dryRun) {
        for (const img of images) console.log(format(img.picks));
        console.log(`[morning-picks] wrote ${images.map((i) => `${today}-intraday-${i.key}.png`).join(", ")} in ${OUT_DIR}`);
        return;
    }

    // --to 8210...: a test send to that number only, without the "sent" marker.
    const testTo = process.argv.includes("--to") ? process.argv[process.argv.indexOf("--to") + 1] : null;
    const numbers = (testTo || process.env.WHATSAPP_TO || "").split(",").map((s) => s.trim()).filter(Boolean);
    if (!numbers.length) throw new Error("WHATSAPP_TO is not set in .env");
    const { sendMessages } = require("../services/whatsapp");
    const messages = images.map((img) => ({ png: img.png, caption: `Intraday watchlist · prediction for ${new Date(`${today}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })} · ${SITE}` }));
    const { sent, failed } = await sendMessages(numbers, messages);
    if (!testTo) fs.writeFileSync(marker, `${new Date().toISOString()} sent=${sent.join(",")} failed=${failed.map((f) => f.number).join(",")}\n`);
    for (const f of failed) console.error(`[morning-picks] could not send to ${f.number}: ${f.error}`);
    console.log(`[morning-picks] ${today}: sent to ${sent.length} number(s)`);
}

main()
    .then(() => db.end?.())
    .then(() => process.exit(0))
    .catch((err) => {
        console.error(`[morning-picks] failed: ${err.message}`);
        process.exit(1);
    });
