import { useEffect, useMemo, useState } from "react";
import axios from "axios";
import { formatDay } from "../utils/tradingDays";

// Company-wise intraday success rate after a buy at a set rise above the open
// (entryPct, 1% by default): of the days the buy happened, the share whose high
// then reached 2/3/4/5/10%+ above the buy price. All stored history (1 year+).
// Made every weekday evening by training/intraday_success_rate.py.

const PAGE = 100;
const UNIVERSES = [
  { key: "all", label: "All stocks" },
  { key: "liquid", label: "Liquid only (₹20 Cr+)" },
];

function Pills({ label, options, value, onChange }) {
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          aria-pressed={value === o.key}
          onClick={() => onChange(o.key)}
          className={`rounded-full border px-4 py-1.5 text-sm font-medium transition ${
            value === o.key
              ? "border-blue-600 bg-blue-600 text-white"
              : "border-slate-200 bg-white text-slate-700 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const rate = (v) => (v == null ? "—" : `${v.toFixed(1)}%`);

// A sortable column header: click to sort by it, again to flip the order.
function Head({ k, sort, setSort, children, right = true }) {
  return (
    <th className={`px-3 py-2 font-medium ${right ? "text-right" : ""}`}>
      <button
        type="button"
        onClick={() => setSort((s) => ({ key: k, desc: s.key === k ? !s.desc : k !== "symbol" }))}
        className="uppercase tracking-wider hover:text-slate-900 dark:hover:text-white"
      >
        {children}
        {sort.key === k && (sort.desc ? " ▼" : " ▲")}
      </button>
    </th>
  );
}

function SuccessRate() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [universe, setUniverse] = useState("liquid");
  // sort: "symbol", "turnover" or a threshold index (its success rate).
  const [sort, setSort] = useState({ key: 0, desc: true });
  // How many rows are shown; starts again at PAGE whenever a filter or the sort changes.
  const [paging, setPaging] = useState({ key: "", n: PAGE });

  useEffect(() => {
    let ignore = false;
    axios
      .get("/api/predictions/success-rate", { timeout: 60000 })
      .then(({ data }) => !ignore && (data.success ? setData(data) : setError(data.message)))
      .catch((err) => !ignore && setError(err.response?.data?.message || "Could not load the success rate report."))
      .finally(() => !ignore && setLoading(false));
    return () => {
      ignore = true;
    };
  }, []);

  const rows = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toUpperCase();
    const value = (r) =>
      sort.key === "symbol"
        ? r.symbol
        : sort.key === "turnover"
          ? r.turnoverCr
          : sort.key === "buy"
            ? r.buyPct
            : sort.key === "max"
              ? (r.avgMax ?? -1)
              : (r.rates[sort.key] ?? -1);
    return data.rows
      .filter(
        (r) =>
          (universe === "all" || r.turnoverCr >= 20) &&
          (!q || r.symbol.includes(q) || (r.company || "").toUpperCase().includes(q))
      )
      .sort((a, b) => {
        const x = value(a);
        const y = value(b);
        const c = typeof x === "string" ? x.localeCompare(y) : x - y;
        return (sort.desc ? -c : c) || a.symbol.localeCompare(b.symbol);
      });
  }, [data, query, universe, sort]);

  const filterKey = JSON.stringify([query, universe, sort]);
  const shown = paging.key === filterKey ? paging.n : PAGE;

  // Median success rate per threshold over the rows shown.
  const medians = useMemo(() => {
    if (!rows.length) return null;
    return rows[0].rates.map((_, i) => {
      const xs = rows.map((r) => r.rates[i]).filter((v) => v != null).sort((a, b) => a - b);
      if (!xs.length) return null;
      const m = Math.floor(xs.length / 2);
      return xs.length % 2 ? xs[m] : (xs[m - 1] + xs[m]) / 2;
    });
  }, [rows]);


  const thresholds = data?.thresholds || [2, 3, 4, 5, 10];

  return (
    <div className="mx-auto max-w-6xl p-4 text-slate-900 sm:p-8 dark:text-slate-100">
      <h1 className="text-3xl font-semibold">Success Rate</h1>
      <p className="mt-2 max-w-3xl text-sm text-slate-500 dark:text-slate-400">
        The buy is not at the open: it happens when the price first reaches {data?.entryPct ?? 1}% above that day's open. On the
        days the buy happened, how often did the price then rise a further 2%, 3%, 4%, 5% or 10% above the buy price, whatever it
        closed at? Buy price = open × (1 + {data?.entryPct ?? 1}%). Max rise after buy = (day's high − buy price) ÷ buy price ×
        100. Success rate = buy days that reached the target ÷ buy days × 100. Buy days = share of all trading days on which the
        buy happened. Volatile stocks reach these levels more often in both directions, so a high rate means big moves, not only
        gains.
      </p>

      {data && (
        <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">
          {formatDay(data.firstDay)} to {formatDay(data.lastDay)} · {data.marketDays} trading days · updated{" "}
          {new Date(data.generatedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
          {data.xlsx && (
            <>
              {" · "}
              <a href="/api/predictions/success-rate/xlsx" className="font-medium text-blue-600 hover:underline dark:text-blue-400">
                Download Excel
              </a>
            </>
          )}
        </p>
      )}

      <div className="mt-6 grid gap-3">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search symbol or company"
          className="w-full max-w-sm rounded-full border border-slate-200 bg-white px-4 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
        />
        <Pills label="Stocks" options={UNIVERSES} value={universe} onChange={setUniverse} />
      </div>

      {error && <p className="mt-6 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">{error}</p>}
      {loading && <p className="mt-6 text-sm text-slate-500">Loading…</p>}

      {data && !loading && (
        <>
          <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-5">
            {thresholds.map((t, i) => (
              <div key={t} className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                <div className="text-xs text-slate-500">Median success rate, {t}%+ after buy</div>
                <div className="mt-1 font-mono text-2xl font-semibold tabular-nums">{medians ? rate(medians[i]) : "—"}</div>
              </div>
            ))}
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Over the {rows.length} stocks shown. Only stocks with at least a year of trading history ({data.minSessions}+ sessions) are
            included.
          </p>

          <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <table className="w-full min-w-[1150px] border-collapse text-sm">
              <thead>
                <tr className="text-left text-[11px] text-slate-500 dark:text-slate-400">
                  <Head k="symbol" sort={sort} setSort={setSort} right={false}>
                    Stock
                  </Head>
                  <Head k="turnover" sort={sort} setSort={setSort}>Turnover ₹Cr</Head>
                  <Head k="buy" sort={sort} setSort={setSort}>Buy days</Head>
                  <Head k="max" sort={sort} setSort={setSort}>Avg max rise</Head>
                  {thresholds.map((t, i) => (
                    <Head key={t} k={i} sort={sort} setSort={setSort}>
                      {t}%+
                    </Head>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, shown).map((r) => (
                  <tr key={r.symbol} className="border-t border-slate-100 dark:border-slate-800">
                    <td className="px-3 py-2">
                      <span className="font-semibold">{r.symbol}</span>
                      <span className="block max-w-[260px] truncate text-xs text-slate-500">{r.company}</span>
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{r.turnoverCr.toLocaleString("en-IN")}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{rate(r.buyPct)}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{r.avgMax == null ? "—" : `+${r.avgMax.toFixed(2)}%`}</td>
                    {r.rates.map((v, i) => (
                      <td key={i} className="px-3 py-2 text-right font-mono tabular-nums">
                        <span className="font-semibold">{rate(v)}</span>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {!rows.length && <p className="px-4 py-3 text-sm italic text-slate-500">No stocks match.</p>}
          </div>
          {rows.length > shown && (
            <button
              type="button"
              onClick={() => setPaging({ key: filterKey, n: shown + PAGE })}
              className="mt-3 rounded-full border border-slate-200 bg-white px-4 py-1.5 text-sm font-medium hover:border-slate-300 dark:border-slate-700 dark:bg-slate-900"
            >
              Show more ({rows.length - shown} left)
            </button>
          )}
        </>
      )}
    </div>
  );
}

export default SuccessRate;
