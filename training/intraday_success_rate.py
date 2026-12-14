"""Company-wise intraday success rate: how often the day's high reached
2/3/4/5/10% above the open.

For every NSE company and every valid trading session (open, high > 0 and
volume > 0) in the window:
    rise % = (high - open) / open * 100
A session counts as a success at a threshold if rise % >= 2, 3, 4, 5 or 10,
whatever the close was (the client asked for the target being reached).
Success rate = successes / valid sessions * 100.

    python intraday_success_rate.py                 # all stored history, writes reports/
    python intraday_success_rate.py --months 12 --end 2026-12-11
"""
import argparse
import os
from datetime import date

import pandas as pd

from db import fetch_df

THRESHOLDS = [2, 3, 4, 5, 10]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--months", type=int, default=0, help="window length; 0 = all stored history (default)")
    parser.add_argument("--end", type=date.fromisoformat, help="last day to include (default: latest candle)")
    parser.add_argument("--min-sessions", type=int, default=250, help="leave out stocks with less history (250 = about one year)")
    parser.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "reports"))
    args = parser.parse_args()

    end = args.end or fetch_df(
        "SELECT max((candle_timestamp + interval '6 hours')::date) AS d FROM historical_prices"
        " WHERE interval = 'day' AND exchange = 'NSE' AND candle_timestamp > now() - interval '30 days'"
    )["d"].iloc[0]
    start = (pd.Timestamp(end) - pd.DateOffset(months=args.months)).date() if args.months else date(2000, 1, 1)

    # Daily candles are stored at 18:30 of the day before or at 00:00 (timestamp
    # without time zone); +6 h lands both on the trading day, as in predict.py.
    df = fetch_df(
        """
        SELECT h.symbol, c.company_name AS company,
               (h.candle_timestamp + interval '6 hours')::date AS day,
               h.open, h.high, h.close, h.volume
        FROM historical_prices h
        LEFT JOIN companies c ON c.exchange = h.exchange AND c.symbol = h.symbol
        WHERE h.exchange = 'NSE' AND h.interval = 'day'
          AND h.candle_timestamp >= %s::date + interval '18 hours'
          AND h.candle_timestamp < %s::date + interval '18 hours'
        """,
        (start, end),  # trading day in (start, end] <=> timestamp in [start 18:00, end 18:00)
    )
    for col in ("open", "high", "close", "volume"):
        df[col] = pd.to_numeric(df[col])
    df = df[(df["open"] > 0) & (df["high"] > 0) & (df["volume"] > 0)]
    df["move"] = (df["high"] - df["open"]) / df["open"] * 100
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
    # Only stocks with a full year or more of history; the session counts then
    # add nothing for the reader, so the report shows the rates alone.
    out = out[out["Valid sessions"] >= args.min_sessions]
    out = out.sort_values("Symbol")
    table = out[["Symbol", "Company", "Avg daily turnover (Rs Cr)"] + [f"Success rate >= {t}% (%)" for t in THRESHOLDS]]

    first, last = df["day"].min(), df["day"].max()
    os.makedirs(args.out, exist_ok=True)
    base = os.path.join(args.out, f"intraday_success_rate_{first}_{last}")
    table.to_csv(base + ".csv", index=False)
    write_json(out, df, args, base)
    try:
        import openpyxl  # noqa: F401
    except ImportError:
        print(f"{len(out)} companies, {first} to {last}: wrote {base}.csv (no openpyxl, so no .xlsx)")
        return
    with pd.ExcelWriter(base + ".xlsx") as xw:
        table.to_excel(xw, sheet_name="Success rate", index=False)
        pd.DataFrame({
            "Item": ["Window", "Exchange", "Stocks", "Valid session", "Rise %", "Success", "Success rate"],
            "Value": [
                f"{first} to {last} ({df['day'].nunique()} trading days)",
                "NSE daily candles",
                f"{len(out)} stocks with {args.min_sessions}+ valid sessions (one year or more of history)",
                "open > 0, high > 0, volume > 0",
                "(day's high - open) / open x 100",
                "rise % >= 2 / 3 / 4 / 5 / 10 (target reached during the day, whatever the close)",
                "successful sessions / valid sessions x 100",
            ],
        }).to_excel(xw, sheet_name="Method", index=False)
    print(f"{len(out)} companies, {first} to {last}: wrote {base}.csv and .xlsx")


def write_json(out, df, args, base):
    """intraday_success_rate_latest.json, read by the website's Success Rate page
    (backend/services/successRate.service.js)."""
    import json
    from datetime import datetime, timezone

    rows = [
        {
            "symbol": r["Symbol"],
            "company": r["Company"] if isinstance(r["Company"], str) else None,
            "turnoverCr": float(r["Avg daily turnover (Rs Cr)"]),
            "rates": [float(r[f"Success rate >= {t}% (%)"]) for t in THRESHOLDS],
        }
        for _, r in out.iterrows()
    ]
    doc = {
        "firstDay": str(df["day"].min()),
        "lastDay": str(df["day"].max()),
        "months": args.months,
        "basis": "high",
        "minSessions": args.min_sessions,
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
