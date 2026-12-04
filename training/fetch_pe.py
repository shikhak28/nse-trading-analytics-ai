"""Nightly P/E, EPS and full company name for liquid NSE stocks from Yahoo Finance (yfinance),
into stock_valuation. Kite has no fundamentals.

    python fetch_pe.py              liquid EQ stocks (Rs 20 crore+/day, no ETFs), ~600, a few minutes
    python fetch_pe.py RELIANCE TCS only these

Yahoo is unofficial: a symbol that fails keeps its old row; the run never
fails the evening chain (run it after the rest, with ';').
"""
import sys
import time

import psycopg2.extras
import yfinance as yf

import db

LIQUID_SQL = """
    SELECT symbol FROM (
      SELECT hp.symbol, avg(hp.close * hp.volume) AS tv
      FROM historical_prices hp
      WHERE hp.exchange = 'NSE' AND hp.interval = 'day' AND hp.candle_timestamp >= now() - interval '30 days'
      GROUP BY hp.symbol
    ) x
    WHERE tv >= 2e8 AND symbol !~ '-' AND symbol !~ '(ETF|BEES|LIQUID|CASHIETF|GILT)'
    ORDER BY tv DESC
"""


def fetch_one(symbol):
    info = yf.Ticker(f"{symbol}.NS").info
    eps = info.get("trailingEps")
    pe = info.get("trailingPE")
    if eps is not None and eps <= 0:
        pe = None  # a loss: P/E has no meaning
    if pe is not None and not (0 < pe < 10000):
        pe = None
    return pe, eps, info.get("longName") or info.get("shortName")


def main():
    symbols = sys.argv[1:] or db.fetch_df(LIQUID_SQL)["symbol"].tolist()
    rows, failed = [], 0
    for s in symbols:
        try:
            pe, eps, name = fetch_one(s)
            if pe is None and eps is None and not name:
                failed += 1
                continue
            rows.append(("NSE", s, pe, eps, name))
        except Exception:
            failed += 1
        time.sleep(0.3)
    if rows:
        with db.get_connection() as conn:
            with conn.cursor() as cur:
                psycopg2.extras.execute_values(
                    cur,
                    """INSERT INTO stock_valuation (exchange, symbol, pe, eps, long_name) VALUES %s
                       ON CONFLICT (exchange, symbol) DO UPDATE
                       SET -- a stock Yahoo gave only a name for keeps its old P/E and EPS
                           pe = CASE WHEN EXCLUDED.pe IS NULL AND EXCLUDED.eps IS NULL THEN stock_valuation.pe ELSE EXCLUDED.pe END,
                           eps = CASE WHEN EXCLUDED.pe IS NULL AND EXCLUDED.eps IS NULL THEN stock_valuation.eps ELSE EXCLUDED.eps END,
                           long_name = COALESCE(EXCLUDED.long_name, stock_valuation.long_name),
                           source = 'yahoo', fetched_at = now()""",
                    rows,
                )
            conn.commit()
    print(f"fetch_pe: {len(rows)} of {len(symbols)} stocks updated, {failed} without data")


if __name__ == "__main__":
    main()
