-- Intraday prices a real trader can get: the official open, the price at
-- 9:20 IST (entry) and at 15:14 IST (exit, before the broker's intraday
-- square-off), plus the volume of the first five minutes. Filled from minute
-- candles each evening (training/intraday_prices.py) and, at 9:20 on a
-- trading day, from a live quote (backend/scripts/morningSnapshot.js).
CREATE TABLE IF NOT EXISTS intraday_prices (
    exchange VARCHAR(16) NOT NULL,
    symbol VARCHAR(64) NOT NULL,
    trade_date DATE NOT NULL,
    open_0915 NUMERIC(14, 4),
    px_0920 NUMERIC(14, 4),
    volume_0915_0920 BIGINT,
    px_1514 NUMERIC(14, 4),
    source VARCHAR(16) NOT NULL DEFAULT 'minute',  -- 'minute' (candles) or 'quote' (live 9:20 snapshot)
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (exchange, symbol, trade_date)
);
CREATE INDEX IF NOT EXISTS idx_intraday_prices_date ON intraday_prices (trade_date);

-- Paper trades: what a strategy would have done each day at the 9:20 entry
-- and 15:14 exit, with an assumed cost. Written by training/paper_trade.py.
CREATE TABLE IF NOT EXISTS paper_trades (
    id SERIAL PRIMARY KEY,
    strategy VARCHAR(32) NOT NULL,
    prediction_date DATE NOT NULL,
    trade_date DATE NOT NULL,
    exchange VARCHAR(16) NOT NULL,
    symbol VARCHAR(64) NOT NULL,
    side SMALLINT NOT NULL,              -- 1 = long, -1 = short
    pick_rank INT NOT NULL,              -- 1 = strongest pick on that side
    score DOUBLE PRECISION,
    entry_px NUMERIC(14, 4),
    exit_px NUMERIC(14, 4),
    gross_return DOUBLE PRECISION,       -- for the side taken (a short that fell is positive)
    cost DOUBLE PRECISION NOT NULL,
    net_return DOUBLE PRECISION,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (strategy, trade_date, symbol, side)
);
CREATE INDEX IF NOT EXISTS idx_paper_trades_strategy_date ON paper_trades (strategy, trade_date);
