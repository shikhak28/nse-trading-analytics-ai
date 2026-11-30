"""Verification job: joins pending predictions against realized prices once
they exist and writes prediction_verification rows. This table is the single
source of truth every accuracy/calibration/IC metric elsewhere reads from --
never recompute "was this right" logic anywhere else.

Approximation in scope for this pass: a prediction's reference trading day is
taken as predicted_at's date (predict.py runs same-day, right after that
day's EOD candle has synced). 'next_day' resolves once the following day's
candle exists. 'eod' resolves on the following day's open/close from
EOD_NEXT_SESSION_FROM on; before that it used the reference day's own
open/close (see the constant below).

Usage:
    python verify.py
"""

from datetime import date

import pandas as pd

import db

# From this prediction date on, predict.py scores eod on that evening's
# snapshot, so it is a forecast of the NEXT session's open-to-close. Older eod
# rows were scored on the previous snapshot and resolve on their own date.
EOD_NEXT_SESSION_FROM = date(2026, 11, 30)

CLASSIFICATION_TARGETS = {"p_move_up_2pct", "p_move_down_2pct", "p_move_up_4pct"}
BIG_MOVE_THRESHOLD = 0.04
MOVE_THRESHOLD = 0.02
CANDLE_DATE_OFFSET = pd.Timedelta(hours=6)
WRITE_BATCH_SIZE = 2000


def trading_date(candle_timestamp):
    """Daily candles are stored at 00:00 or at 18:30 of the previous day,
    depending on the timezone of the process that synced them. Adding 6 hours
    lands both on the real trading date."""
    return (candle_timestamp + CANDLE_DATE_OFFSET).date()


def fetch_next_two_candles(exchange, symbol, reference_date):
    return db.fetch_df(
        """
        SELECT candle_timestamp, open, close
        FROM historical_prices
        WHERE exchange = %s AND symbol = %s AND interval = 'day'
          AND candle_timestamp >= %s::date - INTERVAL '1 day'
          AND (candle_timestamp + INTERVAL '6 hours')::date >= %s
        ORDER BY candle_timestamp ASC
        LIMIT 2
        """,
        (exchange, symbol, reference_date, reference_date),
    )


def verify_row(pred):
    reference_date = pred["predicted_at"].date()
    candles = fetch_next_two_candles(pred["exchange"], pred["symbol"], reference_date)
    if candles.empty:
        return None

    same_day = candles.iloc[0]
    if trading_date(same_day["candle_timestamp"]) != reference_date:
        return None

    if pred["horizon"] == "eod" and reference_date < EOD_NEXT_SESSION_FROM:
        actual_return = float((same_day["close"] - same_day["open"]) / same_day["open"])
    elif pred["horizon"] == "eod":
        if len(candles) < 2:
            return None
        session = candles.iloc[1]
        actual_return = float((session["close"] - session["open"]) / session["open"])
    else:
        if len(candles) < 2:
            return None
        next_day = candles.iloc[1]
        actual_return = float(next_day["close"] / same_day["close"] - 1)

    if pred["target_label"] in CLASSIFICATION_TARGETS:
        actual_up = actual_return >= MOVE_THRESHOLD
        actual_down = actual_return <= -MOVE_THRESHOLD
        actual_binary = {
            "p_move_up_2pct": actual_up,
            "p_move_down_2pct": actual_down,
            "p_move_up_4pct": actual_return >= BIG_MOVE_THRESHOLD,
        }[pred["target_label"]]
        actual_value = float(actual_binary)
        error = actual_value - pred["predicted_value"]
        signal_hit = (pred["predicted_value"] >= 0.5) == actual_binary
    else:
        actual_value = actual_return
        error = actual_value - pred["predicted_value"]
        signal_hit = (pred["predicted_value"] >= 0) == (actual_return >= 0)

    return {
        "prediction_id": int(pred["id"]),
        "prediction_predicted_at": pred["predicted_at"],
        "checkpoint": pred["horizon"],
        "actual_value": actual_value,
        "error": float(error),
        "signal_hit": bool(signal_hit),
        "realized_return": actual_return,
    }


def main():
    for horizon in ["eod", "next_day"]:
        pending = db.fetch_unverified_predictions(horizon)
        print(f"{horizon}: {len(pending)} pending")

        rows = []
        written = 0
        for _, pred in pending.iterrows():
            result = verify_row(pred)
            if result:
                rows.append(result)
            # Saved in batches so a long rebuild can stop and resume: rows
            # already written no longer count as pending.
            if len(rows) >= WRITE_BATCH_SIZE:
                db.insert_verifications(rows)
                written += len(rows)
                print(f"  wrote {written} verification(s) so far")
                rows = []

        db.insert_verifications(rows)
        print(f"  wrote {written + len(rows)} verification(s)")


if __name__ == "__main__":
    main()
