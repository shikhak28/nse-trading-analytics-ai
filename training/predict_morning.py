"""Morning predictions, at 9:20 IST on a trading day: last evening's feature
snapshot plus what the first five minutes showed (gap, move since the open,
volume), scored with the production 'morning' model for today's
9:20 -> 15:14 return. Run right after backend/scripts/morningSnapshot.js.

Usage:
    python predict_morning.py
"""

import argparse
from datetime import date, datetime, timedelta, timezone

import pandas as pd

import db
from build_intraday_dataset import add_morning_features
from config import CACHE_DIR
from predict import score_and_write
from trading_calendar import is_trading_day, load_holidays

HORIZON, TARGET = "morning", "intraday_return"


def previous_trading_day(day, holidays):
    day -= timedelta(days=1)
    while not is_trading_day(day, holidays):
        day -= timedelta(days=1)
    return day


def main():
    today = date.today()
    holidays = load_holidays()
    # --model-id N: score with that (shadow) model as a test, until one is promoted.
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-id", type=int)
    args = parser.parse_args()
    model_row = db.fetch_production_model(HORIZON, TARGET)
    if model_row is None and args.model_id:
        model_row = db.fetch_model_version(args.model_id)
        if model_row is not None and (model_row["horizon"], model_row["target_label"]) != (HORIZON, TARGET):
            raise SystemExit(f"model {args.model_id} is {model_row['horizon']}/{model_row['target_label']}, not {HORIZON}/{TARGET}")
        print(f"no production model, testing with model_versions.id={args.model_id} ({model_row['status'] if model_row is not None else 'missing'})")
    if model_row is None:
        print(f"no production model for {HORIZON}/{TARGET}, skipping")
        return

    # Last evening's snapshot must be from the previous trading day, or it's stale.
    snap = pd.read_parquet(CACHE_DIR / "next_day_latest.parquet")
    snap["candle_timestamp"] = pd.to_datetime(snap["candle_timestamp"])
    snap_day = (snap["candle_timestamp"] + pd.Timedelta(hours=6)).dt.date
    snap = snap[snap_day == previous_trading_day(today, holidays)]

    ctx = db.fetch_df(
        """SELECT exchange, symbol, candle_timestamp, close::float8 AS prev_close,
                  avg(volume) OVER w::float8 AS avg_volume_20
           FROM historical_prices
           WHERE interval = 'day' AND candle_timestamp >= now() - interval '45 days'
           WINDOW w AS (PARTITION BY exchange, symbol ORDER BY candle_timestamp ROWS 19 PRECEDING)"""
    )
    ctx["candle_timestamp"] = pd.to_datetime(ctx["candle_timestamp"])
    live = db.fetch_df(
        """SELECT exchange, symbol, trade_date, open_0915::float8 AS open_0915, px_0920::float8 AS px_0920,
                  volume_0915_0920::float8 AS volume_0915_0920
           FROM intraday_prices WHERE trade_date = %s AND px_0920 > 0""",
        (today,),
    )
    df = snap.merge(ctx, on=["exchange", "symbol", "candle_timestamp"]).merge(live, on=["exchange", "symbol"])
    if df.empty:
        print(f"nothing to score: snapshot {len(snap)}, live quotes {len(live)} for {today}")
        return
    df = add_morning_features(df)
    print(f"{len(df)} stocks have last evening's snapshot and a 9:20 quote")
    score_and_write(model_row, df, HORIZON, TARGET, datetime.now(timezone.utc))


if __name__ == "__main__":
    main()
