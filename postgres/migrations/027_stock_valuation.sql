-- P/E and EPS per stock from Yahoo Finance (training/fetch_pe.py, nightly).
-- Kite has no fundamentals. Yahoo is unofficial: a stock it does not cover
-- keeps its last value, and fetched_at says how old that is.
CREATE TABLE IF NOT EXISTS stock_valuation (
    exchange TEXT NOT NULL DEFAULT 'NSE',
    symbol TEXT NOT NULL,
    pe NUMERIC,          -- trailing P/E; NULL when EPS <= 0 (a loss) or unknown
    eps NUMERIC,         -- trailing 12-month EPS in rupees
    source TEXT NOT NULL DEFAULT 'yahoo',
    fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (exchange, symbol)
);
