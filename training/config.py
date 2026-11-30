import os
from pathlib import Path

from dotenv import load_dotenv

ROOT_DIR = Path(__file__).resolve().parent.parent
load_dotenv(ROOT_DIR / ".env", override=True)

DB_HOST = os.environ["DB_HOST"]
DB_PORT = int(os.environ["DB_PORT"])
DB_NAME = os.environ["DB_NAME"]
DB_USER = os.environ["DB_USER"]
DB_PASSWORD = os.environ["DB_PASSWORD"]

FEATURE_SET_VERSION = "v1"

# 'eod'      -> feature snapshot as-of day t-1's close, predicting day t's
#               own intraday (open->close) return. Answers "which stocks
#               outperform today", decided before today's open.
# 'next_day' -> feature snapshot as-of day t's close, predicting day t+1's
#               close-to-close return. The "predict tomorrow" baseline.
# 'intraday' -> like eod (snapshot as-of day t-1's close), but the label is
#               the return a trader can actually get: 9:20 -> 15:14 IST on
#               day t (intraday_prices), not the official open -> close.
# 'morning'  -> same label, plus what is known at 9:20 on day t (gap, first
#               five minutes). Scored at 9:20 by predict_morning.py, so it
#               is not in TARGET_LABELS (the evening predict.py loop).
HORIZONS = ["eod", "next_day"]

TARGET_LABELS = {
    "eod": ["eod_return"],
    "next_day": ["next_day_return", "p_move_up_2pct", "p_move_down_2pct", "p_move_up_4pct"],
    "intraday": ["intraday_return"],
}

ARTIFACTS_DIR = Path(__file__).resolve().parent / "artifacts"
CACHE_DIR = Path(__file__).resolve().parent / "cache"
EXPORTS_DIR = Path(__file__).resolve().parent / "exports"
