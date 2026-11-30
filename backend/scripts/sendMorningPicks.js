// Sends today's 9:20 picks (buy top 5, short bottom 5) on WhatsApp as one
// image, once a day, right after training/predict_morning.py.
//   node scripts/sendMorningPicks.js
//   node scripts/sendMorningPicks.js --dry-run   only print the message
// Recipients: WHATSAPP_TO in .env, as for sendDailyPicks.js.
const fs = require("fs");
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "..", "..", ".env"), override: true, quiet: true });
const db = require("../config/db");
const { getMorningPicks } = require("../services/morningPicks.service");
const { renderIntradayPng } = require("../services/picksImage");

const OUT_DIR = path.resolve(__dirname, "..", "daily-picks");
const SITE = "https://stockml.duckdns.org/morning-picks";

function format(picks) {
    const line = (p) => `${p.rank}. ${p.symbol}  (model ${p.expected >= 0 ? "+" : ""}${p.expected.toFixed(2)}%)`;
    return [
        `*9:20 picks, ${picks.day}* (intraday, test only)`,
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
    if (!dryRun && fs.existsSync(marker)) return;

    const picks = await getMorningPicks({ source: "morning", day: today });
    if (picks.day !== today || !picks.long.length) {
        console.log(`[morning-picks] no 9:20 predictions for ${today}`);
        return;
    }
    const png = renderIntradayPng(picks, "9:20 model");
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(path.join(OUT_DIR, `${today}-morning.png`), png);
    if (dryRun) {
        console.log(format(picks));
        console.log(`[morning-picks] wrote ${path.join(OUT_DIR, `${today}-morning.png`)}`);
        return;
    }

    const numbers = (process.env.WHATSAPP_TO || "").split(",").map((s) => s.trim()).filter(Boolean);
    if (!numbers.length) throw new Error("WHATSAPP_TO is not set in .env");
    const { sendMessages } = require("../services/whatsapp");
    const { sent, failed } = await sendMessages(numbers, [{ png, caption: `9:20 picks (${today}) ${SITE}` }]);
    fs.writeFileSync(marker, `${new Date().toISOString()} sent=${sent.join(",")} failed=${failed.map((f) => f.number).join(",")}\n`);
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
