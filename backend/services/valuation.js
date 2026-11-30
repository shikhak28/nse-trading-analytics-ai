const db = require("../config/db");

// P/E and EPS from stock_valuation (training/fetch_pe.py, Yahoo Finance).

/** Adds pe and eps (numbers or null) to each row with a `symbol`, in place. */
async function addValuation(rows, exchange = "NSE") {
    const symbols = [...new Set(rows.map((r) => r.symbol))];
    if (!symbols.length) return rows;
    const { rows: found } = await db.query(
        `SELECT symbol, pe::float8 AS pe, eps::float8 AS eps FROM stock_valuation WHERE exchange = $1 AND symbol = ANY($2)`,
        [exchange, symbols]
    );
    const bySymbol = new Map(found.map((r) => [r.symbol, r]));
    for (const r of rows) {
        const v = bySymbol.get(r.symbol);
        r.pe = v?.pe ?? null;
        r.eps = v?.eps ?? null;
    }
    return rows;
}

module.exports = { addValuation };
