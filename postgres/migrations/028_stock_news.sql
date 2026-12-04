-- News headlines per stock (training/fetch_news.py): Yahoo Finance (yfinance)
-- and Google News RSS, de-duplicated by headline, then read by Gemini (free
-- tier) for relevance, sentiment and event type. Kept for the daily images
-- now and as model features once a few months have built up.
CREATE TABLE IF NOT EXISTS stock_news (
    id BIGSERIAL PRIMARY KEY,
    exchange TEXT NOT NULL DEFAULT 'NSE',
    symbol TEXT NOT NULL,
    source TEXT NOT NULL,              -- yahoo | google
    title TEXT NOT NULL,
    title_key TEXT NOT NULL,           -- normalised headline, for de-duplication across sources
    url TEXT,
    publisher TEXT,
    published_at TIMESTAMPTZ NOT NULL,
    fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Filled by Gemini; NULL until read.
    relevant BOOLEAN,                  -- is the headline really about this company?
    sentiment TEXT,                    -- positive | negative | neutral
    event_type TEXT,                   -- results | order | rating | corporate_action | fund_raising | management | legal | deal | price_move | sector | other
    impact SMALLINT,                   -- 1 small .. 3 big, for the share price
    llm_model TEXT,
    classified_at TIMESTAMPTZ,
    UNIQUE (exchange, symbol, title_key)
);

CREATE INDEX IF NOT EXISTS stock_news_symbol_idx ON stock_news (exchange, symbol, published_at DESC);
CREATE INDEX IF NOT EXISTS stock_news_unread_idx ON stock_news (published_at) WHERE classified_at IS NULL;

-- Full company name from Yahoo (Kite's names are cut short), used as the
-- Google News search phrase.
ALTER TABLE stock_valuation ADD COLUMN IF NOT EXISTS long_name TEXT;
