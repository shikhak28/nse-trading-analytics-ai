import { useEffect, useState } from "react";
import axios from "axios";
import { formatDay } from "../utils/tradingDays";

// Intraday picks: buy the top 5, short the bottom 5, enter at 9:20 and exit
// at 15:14, plus the paper-trading record of each strategy.

const SOURCES = [
  { key: "eod", label: "Evening model" },
  { key: "morning", label: "9:20 model (test)" },
];
const STRATEGY_NAMES = { morning_ls5: "9:20 model", eod_ls5: "Evening model", intraday_ls5: "Evening model (9:20 label)" };

const signed = (v) => (v == null ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`);
const tone = (v) =>
  v == null ? "text-slate-400" : v >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400";
const price = (v) => (v == null ? "—" : `₹${Number(v).toFixed(2)}`);

function PicksTable({ title, hint, picks }) {
  return (
    <section className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="text-xs text-slate-500 dark:text-slate-400">{hint}</p>
      {picks.length === 0 ? (
        <p className="mt-3 text-sm italic text-slate-500">No picks.</p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-slate-500 dark:border-slate-700 dark:text-slate-400">
                <th className="px-2 py-2 font-medium">#</th>
                <th className="px-2 py-2 font-medium">Stock</th>
                <th className="px-2 py-2 text-right font-medium">Model expects</th>
                <th className="px-2 py-2 text-right font-medium">9:20 price</th>
                <th className="px-2 py-2 text-right font-medium">3:14 price</th>
                <th className="px-2 py-2 text-right font-medium">Result (after cost)</th>
              </tr>
            </thead>
            <tbody>
              {picks.map((p) => (
                <tr key={p.symbol} className="border-b border-slate-100 dark:border-slate-800">
                  <td className="px-2 py-2 text-slate-400">{p.rank}</td>
                  <td className="px-2 py-2">
                    <div className="font-medium">{p.symbol}</div>
                    <div className="text-xs text-slate-500">{p.company}</div>
                  </td>
                  <td className={`px-2 py-2 text-right ${tone(p.expected)}`}>{signed(p.expected)}</td>
                  <td className="px-2 py-2 text-right">{price(p.entry)}</td>
                  <td className="px-2 py-2 text-right">{price(p.exit)}</td>
                  <td className={`px-2 py-2 text-right font-medium ${tone(p.result)}`}>{signed(p.result)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function MorningPicks() {
  const [source, setSource] = useState("");
  const [day, setDay] = useState("");
  const [data, setData] = useState(null);
  const [paper, setPaper] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let ignore = false;
    const params = {};
    if (source) params.source = source;
    if (day) params.day = day;
    axios
      .get("/api/predictions/morning-picks", { params })
      .then(({ data }) => {
        if (ignore) return;
        if (data.success) {
          setData(data);
          setError(null);
        } else setError(data.message || "Could not load picks.");
      })
      .catch((err) => !ignore && setError(err.response?.data?.message || "Could not load picks."));
    return () => {
      ignore = true;
    };
  }, [source, day]);

  useEffect(() => {
    axios
      .get("/api/predictions/paper-trades")
      .then(({ data }) => data.success && setPaper(data))
      .catch(() => {});
  }, []);

  const current = source || data?.source;

  return (
    <div className="mx-auto max-w-6xl p-4 text-slate-900 sm:p-8 dark:text-slate-100">
      <h1 className="text-3xl font-semibold">Morning Picks</h1>
      <p className="mt-2 max-w-3xl text-sm text-slate-500 dark:text-slate-400">
        Intraday: buy the top 5 and short the bottom 5 at 9:20, close everything at 3:14. Liquid stocks only (₹20 crore+ a day),
        no ETFs. Results include a {data?.cost ?? 0.1}% round-trip cost. This is a test of the model, not advice: the 9:20 model is
        new and has no track record yet.
      </p>

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <div className="flex gap-2" role="group" aria-label="Model">
          {SOURCES.map((s) => (
            <button
              key={s.key}
              type="button"
              aria-pressed={current === s.key}
              onClick={() => {
                setSource(s.key);
                setDay("");
              }}
              className={`rounded-lg border px-3 py-1.5 text-sm ${
                current === s.key
                  ? "border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-900"
                  : "border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900"
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>
        {data?.days?.length > 0 && (
          <>
            <label className="text-sm text-slate-500 dark:text-slate-400" htmlFor="mp-day">
              Prediction made on
            </label>
            <select
              id="mp-day"
              value={day || data.day || ""}
              onChange={(e) => setDay(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
            >
              {data.days.map((d) => (
                <option key={d} value={d}>
                  {formatDay(d)}
                </option>
              ))}
            </select>
          </>
        )}
      </div>

      {error && <p className="mt-4 text-sm text-red-600">{error}</p>}

      {data && !data.day && (
        <p className="mt-6 text-sm italic text-slate-500">
          No predictions from the {current === "morning" ? "9:20" : "evening"} model yet.
        </p>
      )}

      {data?.day && (
        <>
          <p className="mt-4 text-sm">
            Trade day <b>{formatDay(data.tradeDay)}</b> · {data.universe} stocks to choose from ·{" "}
            {data.dayReturn == null ? (
              <span className="text-slate-500">result after 3:14</span>
            ) : (
              <>
                day result <b className={tone(data.dayReturn)}>{signed(data.dayReturn)}</b>
              </>
            )}
          </p>
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <PicksTable title="Buy (long)" hint="Expected to rise: buy at 9:20, sell at 3:14." picks={data.long} />
            <PicksTable title="Short" hint="Expected to fall: sell at 9:20, buy back at 3:14 (intraday MIS)." picks={data.short} />
          </div>
        </>
      )}

      <h2 className="mt-10 text-2xl font-semibold">Paper trading</h2>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
        Every trading day, each model's 5 buys and 5 shorts at 9:20 and 3:14 prices, after cost. Day result = average of the 10 trades.
      </p>
      {!paper?.strategies?.length ? (
        <p className="mt-4 text-sm italic text-slate-500">No paper trades yet. The first ones are written after the market closes.</p>
      ) : (
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          {paper.strategies.map((s) => (
            <section key={s.strategy} className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
              <h3 className="font-semibold">{STRATEGY_NAMES[s.strategy] || s.strategy}</h3>
              <div className="mt-2 grid grid-cols-4 gap-2 text-center text-sm">
                <div>
                  <div className="text-xs text-slate-500">Days</div>
                  <div className="font-semibold">{s.dayCount}</div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">Average / day</div>
                  <div className={`font-semibold ${tone(s.average)}`}>{signed(s.average)}</div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">Total</div>
                  <div className={`font-semibold ${tone(s.total)}`}>{signed(s.total)}</div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">Winning days</div>
                  <div className="font-semibold">{s.winningDays}%</div>
                </div>
              </div>
              <table className="mt-3 w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-slate-500 dark:border-slate-700 dark:text-slate-400">
                    <th className="px-2 py-1 font-medium">Day</th>
                    <th className="px-2 py-1 text-right font-medium">Buys</th>
                    <th className="px-2 py-1 text-right font-medium">Shorts</th>
                    <th className="px-2 py-1 text-right font-medium">Day</th>
                  </tr>
                </thead>
                <tbody>
                  {s.days.slice(0, 20).map((d) => (
                    <tr key={d.day} className="border-b border-slate-100 dark:border-slate-800">
                      <td className="px-2 py-1">{formatDay(d.day)}</td>
                      <td className={`px-2 py-1 text-right ${tone(d.long)}`}>{signed(d.long)}</td>
                      <td className={`px-2 py-1 text-right ${tone(d.short)}`}>{signed(d.short)}</td>
                      <td className={`px-2 py-1 text-right font-medium ${tone(d.dayReturn)}`}>{signed(d.dayReturn)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

export default MorningPicks;
