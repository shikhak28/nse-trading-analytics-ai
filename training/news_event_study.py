"""Does news predict the next day? For every liquid stock and day with
labelled news (stock_news), the news score that day vs the stock's move over
the NEXT session, compared with the average liquid stock that session.

    python news_event_study.py

News day: headlines from 15:30 IST the day before to 15:30 IST that day (as
the News Report page); weekend news counts for the next trading day. News
score: 3 biggest positive impacts minus 3 biggest negative (-9..+9); price-
move-only headlines, sector news and ones not about the company are left out.
"Next day" = close of the news day to the next close (what a trade placed
at the close could get), and next open to close (an intraday trade).
Excess = the stock's move minus the average liquid stock's move that session.
A bucket is worth trading only if its excess beats about 0.10% cost.
"""
import numpy as np
import pandas as pd

import db
from fetch_pe import LIQUID_SQL

PER_SIDE = 3
BUCKETS = [(-99, -3, "score <= -3"), (-2, -1, "-2 to -1"), (0, 0, "0 (mixed)"), (1, 2, "+1 to +2"), (3, 99, "score >= +3")]


def news_scores():
    df = db.fetch_df(
        """SELECT symbol, sentiment, impact,
                  ((published_at + interval '330 minutes' + interval '510 minutes')::date) AS news_day
           FROM stock_news
           WHERE exchange = 'NSE' AND relevant AND event_type NOT IN ('price_move', 'sector')"""
    )
    if df.empty:
        return df
    df = df.sort_values("impact", ascending=False)
    df["n"] = df.groupby(["symbol", "news_day", "sentiment"]).cumcount()
    df = df[df["n"] < PER_SIDE]
    sign = df["sentiment"].map({"positive": 1, "negative": -1}).fillna(0)
    df["pts"] = sign * df["impact"]
    return df.groupby(["symbol", "news_day"], as_index=False)["pts"].sum().rename(columns={"pts": "score"})


def prices(symbols, since):
    df = db.fetch_df(
        """SELECT symbol, (candle_timestamp + interval '330 minutes')::date AS day,
                  open::float8 AS open, close::float8 AS close
           FROM historical_prices
           WHERE exchange = 'NSE' AND interval = 'day' AND symbol = ANY(%s) AND candle_timestamp >= %s
           ORDER BY symbol, candle_timestamp""",
        (list(symbols), since),
    )
    df = df.sort_values(["symbol", "day"])
    g = df.groupby("symbol")
    df["next_close"] = g["close"].shift(-1)
    df["next_open"] = g["open"].shift(-1)
    df["next_day"] = g["day"].shift(-1)
    df["ret_cc"] = df["next_close"] / df["close"] - 1          # close -> next close
    df["ret_oc"] = df["next_close"] / df["next_open"] - 1      # next open -> next close
    for col in ("ret_cc", "ret_oc"):
        df[col] = df[col].where(df[col].abs() < 0.25)        # splits / bad candles
        df[f"ex_{col}"] = df[col] - df.groupby("day")[col].transform("mean")
    return df


def summary(rows, label):
    out = {"bucket": label, "stock-days": len(rows)}
    for col, name in (("ex_ret_cc", "close->close"), ("ex_ret_oc", "open->close")):
        x = rows[col].dropna()
        out[f"{name} excess %"] = round(100 * x.mean(), 3) if len(x) else np.nan
        out[f"{name} beat mkt %"] = round(100 * (x > 0).mean(), 1) if len(x) else np.nan
        out[f"{name} t"] = round(x.mean() / (x.std(ddof=1) / np.sqrt(len(x))), 2) if len(x) > 2 and x.std() > 0 else np.nan
    return out


def main():
    scores = news_scores()
    if scores.empty:
        print("No labelled news yet.")
        return
    liquid = set(db.fetch_df(LIQUID_SQL)["symbol"])
    since = pd.Timestamp(scores["news_day"].min()) - pd.Timedelta(days=10)
    px = prices(liquid, since.date())
    trading_days = np.array(sorted(px["day"].unique()))

    # Weekend / holiday news counts for the next trading day.
    idx = np.searchsorted(trading_days, scores["news_day"].values)
    scores = scores[idx < len(trading_days)].copy()
    scores["day"] = trading_days[idx[idx < len(trading_days)]]
    scores = scores.groupby(["symbol", "day"], as_index=False)["score"].sum()
    scores["score"] = scores["score"].clip(-9, 9)

    merged = px.merge(scores, on=["symbol", "day"], how="left")
    merged = merged[merged["day"].isin(scores["day"].unique()) & merged["ret_cc"].notna()]

    table = [summary(merged[merged["score"].isna()], "no news")]
    for lo, hi, label in BUCKETS:
        table.append(summary(merged[(merged["score"] >= lo) & (merged["score"] <= hi)], label))
    days = merged["day"].nunique()
    print(f"news_event_study: {len(scores)} stock-days with news over {days} trading days "
          f"({pd.Timestamp(merged['day'].min()).date()} to {pd.Timestamp(merged['day'].max()).date()})")
    print(pd.DataFrame(table).to_string(index=False))
    print("Excess = move vs the average liquid stock that session. Trade cost is about 0.10%; "
          "|t| below ~2 is noise.")


if __name__ == "__main__":
    main()
