-- Which past weeks of Google News have been searched per stock by
-- training/backfill_news.py, so each nightly run picks up where the last one
-- stopped. The headlines themselves go into stock_news.
CREATE TABLE IF NOT EXISTS stock_news_backfill (
    exchange TEXT NOT NULL DEFAULT 'NSE',
    symbol TEXT NOT NULL,
    week_start DATE NOT NULL,
    items INT NOT NULL,
    fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (exchange, symbol, week_start)
);
