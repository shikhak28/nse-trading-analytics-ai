"""Fills stock_news with past headlines (Google News, one search per stock
per week) for the most liquid stocks, so a few months of news exist to test
whether news helps the predictions; then Gemini labels them.

    python backfill_news.py                    a night's slice: up to MAX_MINUTES of searches, then labelling
    python backfill_news.py --minutes 20       shorter slice
    python backfill_news.py --classify-only    only label stored headlines

Progress is kept in stock_news_backfill, so every run continues where the last
stopped; newest weeks first. Google answers 429 when asked too fast, so the
run is slow on purpose and stops after a few refusals. Labelling uses its own
Gemini budget and leaves the last 7 days to fetch_news.py.
"""
import argparse
import time
from datetime import date, datetime, timedelta, timezone

import psycopg2.extras

import db
from fetch_news import (DAYS_BACK, GOOGLE_COOLDOWN_S, GOOGLE_MAX_REFUSALS, classify,
                        from_google, stocks, title_key)
import requests

TOP_STOCKS = 200
WEEKS_BACK = 26
MAX_MINUTES = 120
PAUSE_S = 3.0               # slower than the daily run: this one runs for hours
CLASSIFY_CALLS = 300        # Gemini calls per night for old headlines

TOP_SQL = """
    SELECT symbol FROM (
      SELECT hp.symbol, avg(hp.close * hp.volume) AS tv
      FROM historical_prices hp
      WHERE hp.exchange = 'NSE' AND hp.interval = 'day' AND hp.candle_timestamp >= now() - interval '30 days'
      GROUP BY hp.symbol
    ) x
    WHERE tv >= 2e8 AND symbol !~ '-' AND symbol !~ '(ETF|BEES|LIQUID|CASHIETF|GILT)'
    ORDER BY tv DESC LIMIT %s
"""


def weeks():
    """Monday of each past week, newest first, excluding the current week
    (fetch_news.py covers the last DAYS_BACK days)."""
    this_monday = date.today() - timedelta(days=date.today().weekday())
    return [this_monday - timedelta(weeks=i) for i in range(1, WEEKS_BACK + 1)]


def todo(symbols):
    done = db.fetch_df("SELECT symbol, week_start FROM stock_news_backfill WHERE exchange = 'NSE'")
    have = {(r.symbol, r.week_start) for r in done.itertuples()}
    # Newest week for every stock first, then the week before, ...
    return [(s, w) for w in weeks() for s in symbols if (s, w) not in have]


def save(symbol, week, found):
    rows, seen = [], set()
    for source, title, url, publisher, published in found:
        key = title_key(title)
        if key not in seen:
            seen.add(key)
            rows.append(("NSE", symbol, source, title, key, url, publisher, published))
    with db.get_connection() as conn:
        with conn.cursor() as cur:
            if rows:
                psycopg2.extras.execute_values(
                    cur,
                    """INSERT INTO stock_news (exchange, symbol, source, title, title_key, url, publisher, published_at)
                       VALUES %s ON CONFLICT (exchange, symbol, title_key) DO NOTHING""",
                    rows,
                )
            cur.execute(
                """INSERT INTO stock_news_backfill (exchange, symbol, week_start, items) VALUES ('NSE', %s, %s, %s)
                   ON CONFLICT (exchange, symbol, week_start) DO UPDATE SET items = EXCLUDED.items, fetched_at = now()""",
                (symbol, week, len(rows)),
            )
        conn.commit()
    return len(rows)


def fetch(minutes):
    symbols = db.fetch_df(TOP_SQL, (TOP_STOCKS,))["symbol"].tolist()
    names = dict(stocks(symbols))
    jobs = todo(symbols)
    total = len(weeks()) * len(symbols)
    deadline = time.time() + minutes * 60
    done = headlines = refusals = 0
    epoch = datetime(1970, 1, 1, tzinfo=timezone.utc)
    for symbol, week in jobs:
        if time.time() > deadline or refusals >= GOOGLE_MAX_REFUSALS:
            break
        window = (week.isoformat(), (week + timedelta(days=7)).isoformat())
        try:
            found = from_google(names[symbol], epoch, window)
        except requests.HTTPError as err:
            if err.response is not None and err.response.status_code in (429, 503):
                refusals += 1
                print(f"  Google refused ({err.response.status_code}) at {symbol} {week}; cooling down")
                time.sleep(GOOGLE_COOLDOWN_S)
            continue
        except Exception as err:  # noqa: BLE001
            print(f"  {symbol} {week}: {err}")
            continue
        headlines += save(symbol, week, found)
        done += 1
        time.sleep(PAUSE_S)
    left = len(jobs) - done
    print(f"backfill_news: {done} stock-weeks searched, {headlines} headlines; {total - left} of {total} done, {left} left")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--minutes", type=float, default=MAX_MINUTES)
    parser.add_argument("--classify-only", action="store_true")
    args = parser.parse_args()
    if not args.classify_only:
        fetch(args.minutes)
    classify(max_calls=CLASSIFY_CALLS, days=WEEKS_BACK * 7 + 14, skip_days=DAYS_BACK + 4)


if __name__ == "__main__":
    main()
