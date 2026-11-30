"""Builds cache/intraday.parquet for the 'intraday' and 'morning' horizons:
the eod feature rows (snapshot as-of day t-1's close) joined with day t's
intraday_prices, so the label is what a trader can actually get --
buy at 9:20 IST, sell at 15:14 IST -- instead of the official open -> close.
Also adds the MORNING_COLUMNS (known at 9:20 on day t).

Run after build_dataset.py (it reads cache/eod.parquet) and intraday_prices.py.

Usage:
    python build_intraday_dataset.py
"""

import numpy as np
import pandas as pd

import db
from config import CACHE_DIR

# Above this the move is usually a listing, a corporate action or bad data
# (same rule as the Big Movers page).
MAX_ABS_RETURN = 0.2


def daily_context():
    """Per stock and day: that day's close, the 20-day average volume up to
    that day, and the stock's next trading day."""
    daily = db.fetch_df(
        """SELECT exchange, symbol, candle_timestamp, close::float8 AS close, volume::float8 AS volume
           FROM historical_prices WHERE interval = 'day' AND candle_timestamp >= now() - interval '600 days'"""
    )
    daily = daily.sort_values(["exchange", "symbol", "candle_timestamp"])
    daily["candle_timestamp"] = pd.to_datetime(daily["candle_timestamp"])
    g = daily.groupby(["exchange", "symbol"])
    daily["avg_volume_20"] = g["volume"].transform(lambda s: s.rolling(20).mean())
    # Daily candles are stored at 00:00 IST or 18:30 UTC the day before; +6h lands on the trading date.
    daily["day"] = (daily["candle_timestamp"] + pd.Timedelta(hours=6)).dt.date
    daily["trade_date"] = g["day"].shift(-1)
    return daily.rename(columns={"close": "prev_close"})[
        ["exchange", "symbol", "candle_timestamp", "prev_close", "avg_volume_20", "trade_date"]
    ]


def add_morning_features(df):
    """df needs prev_close, avg_volume_20, open_0915, px_0920,
    volume_0915_0920 and trade_date. Same code for training and live."""
    df["gap_0915"] = df["open_0915"] / df["prev_close"] - 1
    df["move_0920"] = df["px_0920"] / df["open_0915"] - 1
    df["gap_to_0920"] = df["px_0920"] / df["prev_close"] - 1
    df["volume_first5_ratio"] = df["volume_0915_0920"] / df["avg_volume_20"].replace(0, np.nan)
    # Market-wide that morning (each value uses only that same morning).
    sane = df["gap_0915"].abs() <= MAX_ABS_RETURN
    by_day = df[sane].groupby("trade_date")
    df["market_gap_0915"] = df["trade_date"].map(by_day["gap_0915"].mean())
    df["market_move_0920"] = df["trade_date"].map(by_day["move_0920"].mean())
    return df


def main():
    eod = pd.read_parquet(CACHE_DIR / "eod.parquet")
    eod["candle_timestamp"] = pd.to_datetime(eod["candle_timestamp"])
    print(f"eod rows: {len(eod)}")

    df = eod.merge(daily_context(), on=["exchange", "symbol", "candle_timestamp"], how="inner")

    ip = db.fetch_df(
        """SELECT exchange, symbol, trade_date, open_0915::float8 AS open_0915, px_0920::float8 AS px_0920,
                  volume_0915_0920::float8 AS volume_0915_0920, px_1514::float8 AS px_1514
           FROM intraday_prices"""
    )
    ip["trade_date"] = pd.to_datetime(ip["trade_date"]).dt.date
    print(f"intraday_prices rows: {len(ip)} ({ip['trade_date'].min()} .. {ip['trade_date'].max()})")

    df = df.merge(ip, on=["exchange", "symbol", "trade_date"], how="inner")
    df["intraday_return"] = df["px_1514"] / df["px_0920"] - 1
    df = df[df["intraday_return"].notna() & (df["intraday_return"].abs() <= MAX_ABS_RETURN)]
    df = add_morning_features(df)

    out = CACHE_DIR / "intraday.parquet"
    df.to_parquet(out, index=False)
    print(f"Wrote {out} ({len(df)} rows, {df['trade_date'].nunique()} trading days)")


if __name__ == "__main__":
    main()
