"""Company-wise open-to-close success rate over the last N months.

For every NSE company and every valid trading session (open, close > 0 and
volume > 0) in the window:
    move % = (close - open) / open * 100
A session counts as a success at a threshold if move % >= 2, 3, 4 or 5.
Success rate = successes / valid sessions * 100.

    python intraday_success_rate.py                 # last 6 months, writes reports/
    python intraday_success_rate.py --months 6 --end 2026-12-11
"""
import argparse
import os
from datetime import date

import pandas as pd

from db import fetch_df

THRESHOLDS = [2, 3, 4, 5]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--months", type=int, default=6)
    parser.add_argument("--end", type=date.fromisoformat, help="last day to include (default: latest candle)")
    parser.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "reports"))
    args = parser.parse_args()

    end = args.end or fetch_df(
        "SELECT max((candle_timestamp + interval '6 hours')::date) AS d FROM historical_prices"
        " WHERE interval = 'day' AND exchange = 'NSE' AND candle_timestamp > now() - interval '30 days'"
    )["d"].iloc[0]
    start = (pd.Timestamp(end) - pd.DateOffset(months=args.months)).date()

    # Daily candles are stored at 18:30 of the day before or at 00:00 (timestamp
    # without time zone); +6 h lands both on the trading day, as in predict.py.
    df = fetch_df(
        """
        SELECT h.symbol, c.company_name AS company,
               (h.candle_timestamp + interval '6 hours')::date AS day,
               h.open, h.close, h.volume
        FROM historical_prices h
        LEFT JOIN companies c ON c.exchange = h.exchange AND c.symbol = h.symbol
        WHERE h.exchange = 'NSE' AND h.interval = 'day'
          AND h.candle_timestamp >= %s::date + interval '18 hours'
          AND h.candle_timestamp < %s::date + interval '18 hours'
        """,
        (start, end),  # trading day in (start, end] <=> timestamp in [start 18:00, end 18:00)
    )
    for col in ("open", "close", "volume"):
        df[col] = pd.to_numeric(df[col])
    df = df[(df["open"] > 0) & (df["close"] > 0) & (df["volume"] > 0)]
    df["move"] = (df["close"] - df["open"]) / df["open"] * 100
    df["turnover_cr"] = df["close"] * df["volume"] / 1e7

    g = df.groupby("symbol")
    out = pd.DataFrame({
        "Company": g["company"].first(),
        "Valid sessions": g.size(),
        "Avg daily turnover (Rs Cr)": g["turnover_cr"].mean().round(2),
    })
    for t in THRESHOLDS:
        out[f"Sessions >= {t}%"] = g["move"].apply(lambda m, t=t: int((m >= t).sum()))
    for t in THRESHOLDS:
        out[f"Success rate >= {t}% (%)"] = (out[f"Sessions >= {t}%"] / out["Valid sessions"] * 100).round(2)
    out = out.reset_index().rename(columns={"symbol": "Symbol"})
    # SYMBOL-BE is the same Kite instrument as SYMBOL once a stock moved to the
    # BE series (see fixFailedSync.js), so its rows are a copy: keep SYMBOL only.
    be = out["Symbol"].str.endswith("-BE") & out["Symbol"].str[:-3].isin(out["Symbol"])
    out = out[~be]
    out = out.sort_values("Symbol")

    os.makedirs(args.out, exist_ok=True)
    base = os.path.join(args.out, f"intraday_success_rate_{start}_{end}")
    out.to_csv(base + ".csv", index=False)
    write_json(out, df, args, base)
    try:
        import openpyxl  # noqa: F401
    except ImportError:
        print(f"{len(out)} companies, {start} to {end}: wrote {base}.csv (no openpyxl, so no .xlsx)")
        return
    with pd.ExcelWriter(base + ".xlsx") as xw:
        out.to_excel(xw, sheet_name="Success rate", index=False)
        pd.DataFrame({
            "Item": ["Window", "Exchange", "Valid session", "Move %", "Success", "Success rate"],
            "Value": [
                f"{start} (excl.) to {end} (incl.), last {args.months} months",
                "NSE daily candles",
                "open > 0, close > 0, volume > 0",
                "(close - open) / open x 100",
                "move % >= 2 / 3 / 4 / 5",
                "successful sessions / valid sessions x 100",
            ],
        }).to_excel(xw, sheet_name="Method", index=False)
    print(f"{len(out)} companies, {start} to {end}: wrote {base}.csv and .xlsx")


def write_json(out, df, args, base):
    """intraday_success_rate_latest.json, read by the website's Success Rate page
    (backend/services/successRate.service.js)."""
    import json
    from datetime import datetime, timezone

    rows = [
        {
            "symbol": r["Symbol"],
            "company": r["Company"] if isinstance(r["Company"], str) else None,
            "sessions": int(r["Valid sessions"]),
            "turnoverCr": float(r["Avg daily turnover (Rs Cr)"]),
            "hits": [int(r[f"Sessions >= {t}%"]) for t in THRESHOLDS],
            "rates": [float(r[f"Success rate >= {t}% (%)"]) for t in THRESHOLDS],
        }
        for _, r in out.iterrows()
    ]
    doc = {
        "firstDay": str(df["day"].min()),
        "lastDay": str(df["day"].max()),
        "months": args.months,
        "marketDays": int(df["day"].nunique()),
        "thresholds": THRESHOLDS,
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "xlsx": os.path.basename(base) + ".xlsx",
        "rows": rows,
    }
    tmp = os.path.join(args.out, "intraday_success_rate_latest.json.tmp")
    with open(tmp, "w") as f:
        json.dump(doc, f, separators=(",", ":"))
    os.replace(tmp, os.path.join(args.out, "intraday_success_rate_latest.json"))


if __name__ == "__main__":
    main()
