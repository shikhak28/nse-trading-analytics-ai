"""Fills intraday_prices from minute candles: the official open (9:15 IST),
the 9:20 entry price, the 9:15-9:20 volume and the 15:14 exit price, per
stock per trading day. Minute candles are stored in UTC, so 9:15 IST is 03:45.

Usage:
    python intraday_prices.py                     # the last 7 days
    python intraday_prices.py --since 2025-09-01  # backfill
"""

import argparse
from datetime import date, datetime, timedelta

import db

# One day at a time so each query stays on that day's partition.
SQL = """
INSERT INTO intraday_prices (exchange, symbol, trade_date, open_0915, px_0920, volume_0915_0920, px_1514, source, updated_at)
SELECT exchange, symbol, %(day)s::date,
       (array_agg(open ORDER BY candle_timestamp) FILTER (WHERE t = '03:45'))[1],
       -- the first trade at or after 9:20 (a quiet stock may skip a minute)
       (array_agg(open ORDER BY candle_timestamp) FILTER (WHERE t >= '03:50' AND t < '03:55'))[1],
       sum(volume) FILTER (WHERE t >= '03:45' AND t < '03:50'),
       -- the last trade up to 15:14
       (array_agg(close ORDER BY candle_timestamp DESC) FILTER (WHERE t >= '09:35' AND t <= '09:44'))[1],
       'minute', now()
FROM (
    SELECT exchange, symbol, open, close, volume, candle_timestamp, candle_timestamp::time AS t
    FROM historical_prices
    WHERE interval = 'minute' AND candle_timestamp >= %(day)s::date AND candle_timestamp < %(day)s::date + 1
      AND (candle_timestamp::time BETWEEN '03:45' AND '03:54' OR candle_timestamp::time BETWEEN '09:35' AND '09:44')
) m
GROUP BY exchange, symbol
ON CONFLICT (exchange, symbol, trade_date) DO UPDATE SET
    open_0915 = EXCLUDED.open_0915, px_0920 = EXCLUDED.px_0920,
    volume_0915_0920 = EXCLUDED.volume_0915_0920, px_1514 = EXCLUDED.px_1514,
    source = 'minute', updated_at = now()
"""


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--since", type=date.fromisoformat, help="first day to fill (default: 7 days ago)")
    args = parser.parse_args()

    day = args.since or (date.today() - timedelta(days=7))
    conn = db.get_connection()
    try:
        while day <= date.today():
            if day.weekday() < 5:
                started = datetime.now()
                with conn.cursor() as cur:
                    cur.execute(SQL, {"day": day})
                    n = cur.rowcount
                conn.commit()
                if n:
                    print(f"  {day}: {n} stocks ({(datetime.now() - started).seconds}s)")
            day += timedelta(days=1)
    finally:
        conn.close()


if __name__ == "__main__":
    main()
