"""Paper trading: what each strategy would have done, at prices a trader can
actually get -- enter at 9:20 IST, exit at 15:14 IST (intraday_prices) --
with an assumed round-trip cost. Writes paper_trades; run each evening after
intraday_prices.py. Days already written are skipped.

Each strategy: liquid stocks only (Rs 20 crore+/day), EQ series, no ETFs.
Long the top N by the model's score, short the bottom N (intraday shorting
is allowed in the cash market).

Usage:
    python paper_trade.py
    python paper_trade.py --report        # print the running totals too
"""

import argparse
import re
from datetime import date, timedelta

import numpy as np
import pandas as pd

import db
from trading_calendar import is_trading_day, load_holidays

LIQUID = 2e8
COST = 0.001  # round trip, intraday: brokerage + STT + charges + some slippage
N = 5
FUND = re.compile(r"\bETF\b|BEES|LIQUID|CASHIETF|GILT", re.I)

# name -> (horizon, target_label, first prediction date, made on the trade day itself?)
STRATEGIES = {
    # eod scored on the evening's own snapshot from 2026-11-30 (predict.py fix).
    "eod_ls5": ("eod", "eod_return", date(2026, 11, 30), False),
    "intraday_ls5": ("intraday", "intraday_return", date(2026, 12, 1), False),
    "morning_ls5": ("morning", "intraday_return", date(2026, 12, 1), True),
}


def liquid_symbols(day):
    """Symbols whose 20-day average traded value up to `day` is Rs 20 crore+."""
    rows = db.fetch_df(
        """SELECT exchange, symbol, avg(close * volume)::float8 AS tv20 FROM (
               SELECT exchange, symbol, close, volume,
                      row_number() OVER (PARTITION BY exchange, symbol ORDER BY candle_timestamp DESC) AS rn
               FROM historical_prices
               WHERE interval = 'day' AND candle_timestamp < %s::date + 1 AND candle_timestamp >= %s::date - 40
           ) x WHERE rn <= 20 GROUP BY exchange, symbol HAVING count(*) >= 15""",
        (day, day),
    )
    return set(map(tuple, rows.loc[rows["tv20"] >= LIQUID, ["exchange", "symbol"]].values))


def trade_day_for(pday, same_day, holidays):
    """The session a prediction made on `pday` trades: the same day for the
    morning model, otherwise the next NSE trading day."""
    day = pday if same_day else pday + timedelta(days=1)
    while not is_trading_day(day, holidays):
        day += timedelta(days=1)
    return day


def run_strategy(name, horizon, target, first_day, same_day, companies, holidays):
    done = set(db.fetch_df("SELECT DISTINCT trade_date FROM paper_trades WHERE strategy = %s", (name,))["trade_date"])
    pred_days = db.fetch_df(
        """SELECT DISTINCT (predicted_at + interval '330 minutes')::date AS d FROM predictions
           WHERE horizon = %s AND target_label = %s AND predicted_at >= %s::date - 1""",
        (horizon, target, first_day),
    )["d"]
    for pday in sorted(d for d in pred_days if d >= first_day):
        tday = trade_day_for(pday, same_day, holidays)
        if tday in done or tday > date.today():
            continue
        preds = db.fetch_df(
            """SELECT DISTINCT ON (exchange, symbol) exchange, symbol, predicted_value::float8 AS score
               FROM predictions
               WHERE horizon = %s AND target_label = %s
                 AND (predicted_at + interval '330 minutes')::date = %s
               ORDER BY exchange, symbol, predicted_at DESC""",
            (horizon, target, pday),
        )
        prices = db.fetch_df(
            """SELECT exchange, symbol, px_0920::float8 AS entry, px_1514::float8 AS exit
               FROM intraday_prices WHERE trade_date = %s AND px_0920 > 0 AND px_1514 > 0""",
            (tday,),
        )
        liquid = liquid_symbols(pday)
        df = preds.merge(prices, on=["exchange", "symbol"])
        if df.empty:  # no 9:20 / 3:14 prices that day; df[[]] would drop every column
            print(f"  {name}: {pday} -> {tday}: no prices, skipped")
            continue
        df = df[[(e, s) in liquid for e, s in zip(df["exchange"], df["symbol"])]]
        df = df[~df["symbol"].str.contains("-")]  # EQ series only (BE/SM can't be traded intraday)
        df = df[[not FUND.search(f"{s} {companies.get(s, '')}") for s in df["symbol"]]]
        df = df[(df["exit"] / df["entry"] - 1).abs() <= 0.2]
        if len(df) < 2 * N:
            print(f"  {name}: {pday} -> {tday}: only {len(df)} tradable stocks, skipped")
            continue

        df = df.sort_values("score", ascending=False)
        legs = [(df.head(N), 1), (df.tail(N).iloc[::-1], -1)]
        rows = []
        for leg, side in legs:
            for rank, r in enumerate(leg.itertuples(index=False), 1):
                gross = side * (r.exit / r.entry - 1)
                rows.append((name, pday, tday, r.exchange, r.symbol, side, rank, r.score, r.entry, r.exit,
                             gross, COST, gross - COST))
        conn = db.get_connection()
        try:
            with conn.cursor() as cur:
                cur.executemany(
                    """INSERT INTO paper_trades (strategy, prediction_date, trade_date, exchange, symbol, side, pick_rank,
                           score, entry_px, exit_px, gross_return, cost, net_return)
                       VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                       ON CONFLICT (strategy, trade_date, symbol, side) DO NOTHING""",
                    rows,
                )
            conn.commit()
        finally:
            conn.close()
        day_ret = np.mean([r[-1] for r in rows])
        print(f"  {name}: {pday} -> {tday}: {len(rows)} trades, day {day_ret * 100:+.2f}% after cost")


def report():
    df = db.fetch_df("SELECT strategy, trade_date, side, net_return FROM paper_trades")
    if df.empty:
        print("no paper trades yet")
        return
    for name, g in df.groupby("strategy"):
        daily = g.groupby("trade_date")["net_return"].mean()
        longs = g[g["side"] == 1].groupby("trade_date")["net_return"].mean()
        shorts = g[g["side"] == -1].groupby("trade_date")["net_return"].mean()
        print(f"{name}: {len(daily)} days, long/short {daily.mean() * 100:+.3f}%/day "
              f"(long {longs.mean() * 100:+.3f}%, short {shorts.mean() * 100:+.3f}%), "
              f"winning days {(daily > 0).mean():.0%}, total {daily.sum() * 100:+.2f}%")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--report", action="store_true")
    args = parser.parse_args()

    companies = dict(db.fetch_df("SELECT symbol, company_name FROM companies WHERE exchange = 'NSE'").values)
    holidays = load_holidays()
    for name, (horizon, target, first_day, same_day) in STRATEGIES.items():
        run_strategy(name, horizon, target, first_day, same_day, companies, holidays)
    if args.report:
        report()


if __name__ == "__main__":
    main()
