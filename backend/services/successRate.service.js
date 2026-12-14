const fs = require("fs");
const path = require("path");

// Written by training/intraday_success_rate.py (cron, every weekday evening):
// per company, the share of sessions over the last 6 months that closed 2/3/4/5%+
// above the open.
const REPORT_DIR = path.resolve(__dirname, "..", "..", "training", "reports");
const LATEST = path.join(REPORT_DIR, "intraday_success_rate_latest.json");

let cache = { mtimeMs: 0, doc: null };

/** The latest report, re-read only when the file changes. Null if none yet. */
function getSuccessRate() {
    let stat;
    try {
        stat = fs.statSync(LATEST);
    } catch {
        return null;
    }
    if (stat.mtimeMs !== cache.mtimeMs) {
        cache = { mtimeMs: stat.mtimeMs, doc: JSON.parse(fs.readFileSync(LATEST, "utf8")) };
    }
    return cache.doc;
}

/** Path of the latest report's Excel file, or null. */
function successRateXlsx() {
    const doc = getSuccessRate();
    if (!doc?.xlsx) return null;
    const file = path.join(REPORT_DIR, path.basename(doc.xlsx));
    return fs.existsSync(file) ? file : null;
}

module.exports = { getSuccessRate, successRateXlsx };
