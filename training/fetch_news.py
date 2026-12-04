"""News headlines for liquid NSE stocks, from Yahoo Finance (yfinance) and
Google News RSS, into stock_news; then Gemini (free tier) reads the new ones
for relevance, sentiment and event type.

    python fetch_news.py                 liquid EQ stocks (~750): fetch + classify, ~10 min
    python fetch_news.py RELIANCE TCS    only these
    python fetch_news.py --classify-only read headlines already stored

Both sources are unofficial and free. A stock or a source that fails is
skipped; the run never fails the cron chain (run it with ';').
Headlines older than DAYS_BACK days are not stored.
"""
import argparse
import json
import os
import re
import time
import urllib.parse
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime

import psycopg2.extras
import requests
import yfinance as yf

import db
from fetch_pe import LIQUID_SQL

DAYS_BACK = 3
GOOGLE_PAUSE_S = 2.0     # Google News answers 429 to faster runs
GOOGLE_COOLDOWN_S = 90  # after a 429: wait, then go on
GOOGLE_MAX_REFUSALS = 3
UA = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36"}

GEMINI_API = "https://generativelanguage.googleapis.com/v1beta/models"
GEMINI_MODELS = ["gemini-3.5-flash", "gemini-3.8-flash", "gemini-3.7-flash"]  # as backend/services/gemini.js
# The free tier gives each flash model only 20 calls a day; the lite models get
# far more. Their labels matched flash on 79% of sentiments with no
# positive/negative flips (100-headline check, 2026-12-05). llm_model records which.
GEMINI_LITE = ["gemini-3.1-flash-lite", "gemini-flash-lite-latest", "gemini-3.5-flash-lite"]
BATCH = 100             # headlines per Gemini call
GEMINI_PAUSE_S = 7      # free tier allows ~10 calls a minute
GEMINI_BUSY_WAIT_S = 45 # all models busy (503/429): wait and try again
GEMINI_BUSY_TRIES = 4
EVENT_TYPES = ["results", "order", "rating", "corporate_action", "fund_raising", "management",
               "legal", "deal", "price_move", "sector", "other"]

NAME_SUFFIX = re.compile(r"[\s,.]*\b(limited|ltd|ltd\.|l)\.?$", re.I)


def clean_name(name):
    name = re.sub(r"\s+", " ", (name or "").strip())
    for _ in range(2):
        name = NAME_SUFFIX.sub("", name).strip()
    return name


def title_key(title):
    return re.sub(r"[^a-z0-9]+", " ", title.lower()).strip()[:160]


def stocks(symbols):
    sql = """
        SELECT c.symbol, COALESCE(v.long_name, c.company_name) AS name
        FROM companies c LEFT JOIN stock_valuation v ON v.exchange = c.exchange AND v.symbol = c.symbol
        WHERE c.exchange = 'NSE' AND c.symbol = ANY(%s)
    """
    df = db.fetch_df(sql, (list(symbols),))
    names = dict(zip(df["symbol"], df["name"]))
    return [(s, clean_name(names.get(s) or s)) for s in symbols]


def from_yahoo(symbol, since):
    out = []
    for n in yf.Ticker(f"{symbol}.NS").news or []:
        c = n.get("content") or n
        title = (c.get("title") or "").strip()
        when = c.get("pubDate") or c.get("displayTime")
        if not title or not when:
            continue
        published = datetime.fromisoformat(when.replace("Z", "+00:00"))
        if published < since:
            continue
        url = (c.get("canonicalUrl") or {}).get("url") or (c.get("clickThroughUrl") or {}).get("url")
        publisher = (c.get("provider") or {}).get("displayName")
        out.append(("yahoo", title, url, publisher, published))
    return out


def from_google(name, since, window=None):
    """Google News RSS search for the company name. `window` = (after, before)
    ISO dates searches a past week instead of the last DAYS_BACK days."""
    span = f"after:{window[0]} before:{window[1]}" if window else f"when:{DAYS_BACK}d"
    q = urllib.parse.quote(f'"{name}" {span}')
    r = requests.get(f"https://news.google.com/rss/search?q={q}&hl=en-IN&gl=IN&ceid=IN:en", headers=UA, timeout=20)
    r.raise_for_status()
    out = []
    for item in ET.fromstring(r.content).findall(".//item"):
        title = (item.findtext("title") or "").strip()
        publisher = (item.findtext("source") or "").strip() or None
        # Google appends " - Publisher" to every title.
        if publisher and title.endswith(f" - {publisher}"):
            title = title[: -len(publisher) - 3].strip()
        try:
            published = parsedate_to_datetime(item.findtext("pubDate"))
        except (TypeError, ValueError):
            continue
        if not title or published < since:
            continue
        out.append(("google", title, item.findtext("link"), publisher, published))
    return out


def fetch(symbols):
    since = datetime.now(timezone.utc) - timedelta(days=DAYS_BACK)
    rows, refusals, counts = [], 0, {"yahoo": 0, "google": 0}
    for symbol, name in stocks(symbols):
        found = []
        try:
            found += from_yahoo(symbol, since)
        except Exception:  # noqa: BLE001 - unofficial source, skip the stock
            pass
        if refusals < GOOGLE_MAX_REFUSALS:
            for attempt in (1, 2):
                try:
                    found += from_google(name, since)
                    break
                except requests.HTTPError as err:
                    if err.response is None or err.response.status_code not in (429, 503):
                        break
                    refusals += 1
                    if refusals >= GOOGLE_MAX_REFUSALS:
                        print(f"  Google News refused {refusals} times; no more Google this run (stopped at {symbol})")
                        break
                    time.sleep(GOOGLE_COOLDOWN_S)
                except Exception:  # noqa: BLE001
                    break
            time.sleep(GOOGLE_PAUSE_S)
        seen = set()
        for source, title, url, publisher, published in found:
            key = title_key(title)
            if key in seen:
                continue
            seen.add(key)
            counts[source] += 1
            rows.append(("NSE", symbol, source, title, key, url, publisher, published))
    inserted = 0
    if rows:
        with db.get_connection() as conn:
            with conn.cursor() as cur:
                result = psycopg2.extras.execute_values(
                    cur,
                    """INSERT INTO stock_news (exchange, symbol, source, title, title_key, url, publisher, published_at)
                       VALUES %s ON CONFLICT (exchange, symbol, title_key) DO NOTHING RETURNING id""",
                    rows, fetch=True,
                )
                inserted = len(result)
            conn.commit()
    print(f"fetch_news: {len(symbols)} stocks, {counts['yahoo']} Yahoo + {counts['google']} Google headlines, {inserted} new")


SCHEMA = {
    "type": "ARRAY",
    "items": {
        "type": "OBJECT",
        "properties": {
            "id": {"type": "INTEGER"},
            "relevant": {"type": "BOOLEAN", "description": "True only if the headline is mainly about this company"},
            "sentiment": {"type": "STRING", "enum": ["positive", "negative", "neutral"]},
            "event_type": {"type": "STRING", "enum": EVENT_TYPES},
            "impact": {"type": "INTEGER", "description": "Likely effect on the share price: 1 small, 2 medium, 3 big"},
        },
        "required": ["id", "relevant", "sentiment", "event_type", "impact"],
    },
}

PROMPT = """You label Indian stock market news headlines for one company each.
For every line (id | NSE symbol | company | headline) return:
- relevant: true only if the headline is mainly about that company (not a list of many stocks, not another company with a similar name).
- sentiment: for that company's share price: positive, negative or neutral.
- event_type: results (quarterly numbers), order (contract/order win), rating (broker target, upgrade, downgrade),
  corporate_action (dividend, bonus, split, buyback), fund_raising (QIP, rights, stake sale, block deal), management,
  legal (SEBI, court, tax, penalty), deal (merger, acquisition, JV), price_move (only reports that the share rose/fell
  or hit a circuit, no new information), sector (industry or macro news), other.
- impact: 1 small, 2 medium, 3 big.
Return one object per id."""


_out_of_quota = set()  # models that answered 429 this run: their daily quota is gone


def ask_gemini(lines, key):
    body = {
        "contents": [{"parts": [{"text": PROMPT + "\n\n" + "\n".join(lines)}]}],
        "generationConfig": {"temperature": 0.1, "responseMimeType": "application/json", "responseSchema": SCHEMA},
    }
    first = os.environ.get("GEMINI_MODEL")
    models = [first] + [m for m in GEMINI_MODELS if m != first] if first else list(GEMINI_MODELS)
    models += [m for m in GEMINI_LITE if m not in models]
    last = None
    for model in models:
        if model in _out_of_quota:
            continue
        try:
            r = requests.post(f"{GEMINI_API}/{model}:generateContent", json=body,
                              headers={"x-goog-api-key": key}, timeout=120)
        except requests.RequestException as err:
            last = f"{model}: {err.__class__.__name__}"
            continue
        if r.status_code == 404 or (r.status_code == 429 and "PerDay" in r.text):
            _out_of_quota.add(model)  # gone or out of today's calls: skip it for the rest of the run
        if r.status_code in (404, 429, 500, 503):
            last = f"{model}: {r.status_code}"
            continue
        r.raise_for_status()
        parts = r.json().get("candidates", [{}])[0].get("content", {}).get("parts", [])
        try:
            return json.loads("".join(p.get("text", "") for p in parts)), model
        except ValueError:
            last = f"{model}: unreadable answer"
    raise RuntimeError(last or "no Gemini model answered")


def classify(max_calls=120, days=7, skip_days=0):
    """Labels unread headlines published between `days` and `skip_days` days ago,
    newest first, in at most `max_calls` Gemini calls."""
    key = os.environ.get("GEMINI_API_KEY")
    if not key:
        print("classify: GEMINI_API_KEY not set, skipped")
        return
    df = db.fetch_df(
        """SELECT n.id, n.symbol, COALESCE(v.long_name, c.company_name, n.symbol) AS name, n.title
           FROM stock_news n
           LEFT JOIN stock_valuation v ON v.exchange = n.exchange AND v.symbol = n.symbol
           LEFT JOIN companies c ON c.exchange = n.exchange AND c.symbol = n.symbol
           WHERE n.classified_at IS NULL
             AND n.published_at >= now() - make_interval(days => %s)
             AND n.published_at <  now() - make_interval(days => %s)
           ORDER BY n.published_at DESC""",
        (days, skip_days),
    )
    done = calls = 0
    for start in range(0, len(df), BATCH):
        if calls >= max_calls:
            break
        chunk = df.iloc[start:start + BATCH]
        lines = [f"{r.id} | {r.symbol} | {clean_name(r.name)} | {r.title}" for r in chunk.itertuples()]
        answers = None
        for attempt in range(GEMINI_BUSY_TRIES):
            try:
                answers, model = ask_gemini(lines, key)
                break
            except Exception as err:  # noqa: BLE001
                last_err = err
                time.sleep(GEMINI_BUSY_WAIT_S)
        if answers is None:
            print(f"classify: stopped, {last_err}")
            break
        calls += 1
        ids = set(chunk["id"])
        rows = [
            (a["id"], bool(a["relevant"]), a["sentiment"], a["event_type"], max(1, min(3, int(a["impact"]))), model)
            for a in answers
            if a.get("id") in ids and a.get("sentiment") in ("positive", "negative", "neutral") and a.get("event_type") in EVENT_TYPES
        ]
        if rows:
            with db.get_connection() as conn:
                with conn.cursor() as cur:
                    psycopg2.extras.execute_values(
                        cur,
                        """UPDATE stock_news n SET relevant = v.relevant, sentiment = v.sentiment, event_type = v.event_type,
                                  impact = v.impact, llm_model = v.model, classified_at = now()
                           FROM (VALUES %s) AS v(id, relevant, sentiment, event_type, impact, model)
                           WHERE n.id = v.id""",
                        rows,
                    )
                conn.commit()
            done += len(rows)
        time.sleep(GEMINI_PAUSE_S)
    print(f"classify: {done} of {len(df)} unread headlines labelled in {calls} Gemini call(s)")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("symbols", nargs="*")
    parser.add_argument("--classify-only", action="store_true")
    args = parser.parse_args()
    if not args.classify_only:
        fetch(args.symbols or db.fetch_df(LIQUID_SQL)["symbol"].tolist())
    classify()


if __name__ == "__main__":
    main()
