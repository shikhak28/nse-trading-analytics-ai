"""Company-wise intraday success rate after a buy at a set rise above the open.

The buy is not at the open: it is placed when the price first reaches
--entry % above the day's open (default 1%). For every NSE company:
    buy price  = open x (1 + entry / 100)
    buy day    = a valid session (open, high > 0, volume > 0) whose high reached the buy price
    max rise % = (day's high - buy price) / buy price x 100
A buy day is a success at a target if max rise % >= 2, 3, 4, 5 or 10, whatever
the close. The day's high always comes after the buy (the price must pass the
buy price to go higher), so daily candles are enough.
    Buy days %     = buy days / valid sessions x 100
    Success rate % = successful buy days / buy days x 100
With --entry 0 the buy is at the open (every session is a buy day).

    python intraday_success_rate.py                 # all stored history, writes reports/
    python intraday_success_rate.py --entry 1 --months 12 --end 2026-12-11
"""
import argparse
import os
from datetime import date

import pandas as pd

from db import fetch_df

THRESHOLDS = [2, 3, 4, 5, 10]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--entry", type=float, default=1.0, help="buy when the price is this %% above the open (0 = at the open)")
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
    df["turnover_cr"] = df["close"] * df["volume"] / 1e7
    buy_price = df["open"] * (1 + args.entry / 100)
    df["bought"] = df["high"] >= buy_price - 1e-9
    df["move"] = (df["high"] - buy_price) / buy_price * 100  # only read on buy days

    g = df.groupby("symbol")
    bought = df[df["bought"]].groupby("symbol")
    out = pd.DataFrame({
        "Company": g["company"].first(),
        "Valid sessions": g.size(),
        "Avg daily turnover (Rs Cr)": g["turnover_cr"].mean().round(2),
        "Buy days": bought.size(),
    }).fillna({"Buy days": 0})
    out["Buy days (%)"] = (out["Buy days"] / out["Valid sessions"] * 100).round(2)
    out["Avg max rise after buy (%)"] = bought["move"].mean().round(2)
    for t in THRESHOLDS:
        hits = bought["move"].apply(lambda m, t=t: int((m >= t - 1e-9).sum()))
        out[f"Success rate >= {t}% (%)"] = (hits / out["Buy days"] * 100).round(2)
    out = out.reset_index().rename(columns={"symbol": "Symbol"})
    # SYMBOL-BE is the same Kite instrument as SYMBOL once a stock moved to the
    # BE series (see fixFailedSync.js), so its rows are a copy: keep SYMBOL only.
    be = out["Symbol"].str.endswith("-BE") & out["Symbol"].str[:-3].isin(out["Symbol"])
    out = out[~be]
    # Only stocks with a full year or more of history; the session counts then
    # add nothing for the reader, so the report shows the rates alone.
    out = out[out["Valid sessions"] >= args.min_sessions]
    out = out.sort_values("Symbol")
    table = out[["Symbol", "Company", "Avg daily turnover (Rs Cr)", "Buy days (%)", "Avg max rise after buy (%)"]
                + [f"Success rate >= {t}% (%)" for t in THRESHOLDS]]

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
            "Item": ["Window", "Exchange", "Stocks", "Valid session", "Buy price", "Buy day", "Buy days %",
                     "Max rise after buy %", "Success", "Success rate", "Avg max rise after buy"],
            "Value": [
                f"{first} to {last} ({df['day'].nunique()} trading days)",
                "NSE daily candles",
                f"{len(out)} stocks with {args.min_sessions}+ valid sessions (one year or more of history)",
                "open > 0, high > 0, volume > 0",
                f"open x {1 + args.entry / 100:g} (bought when the price is {args.entry:g}% above the open)",
                "a session whose high reached the buy price",
                "buy days / valid sessions x 100",
                "(day's high - buy price) / buy price x 100",
                "max rise after buy >= 2 / 3 / 4 / 5 / 10 % (target reached during the day, whatever the close)",
                "successful buy days / buy days x 100",
                "average of the max rise after buy over the buy days",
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
            "buyPct": float(r["Buy days (%)"]),
            "avgMax": None if pd.isna(r["Avg max rise after buy (%)"]) else float(r["Avg max rise after buy (%)"]),
            "rates": [None if pd.isna(r[f"Success rate >= {t}% (%)"]) else float(r[f"Success rate >= {t}% (%)"]) for t in THRESHOLDS],
        }
        for _, r in out.iterrows()
    ]
    doc = {
        "firstDay": str(df["day"].min()),
        "lastDay": str(df["day"].max()),
        "months": args.months,
        "basis": "high",
        "entryPct": args.entry,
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
