import { useEffect, useState } from "react";
import axios from "axios";
import { formatDay } from "../utils/tradingDays";

// Daily News Report: each liquid stock's news score (from Yahoo + Google News
// headlines, read by AI) set against the model's prediction. A test: the
// model itself does not use news yet.

const signed = (v, digits = 2) => (v == null ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(digits)}%`);
const tone = (v) =>
  v == null ? "text-slate-400" : v >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400";

const LISTS = [
  { key: "up4", label: "Big Jump", hint: "Chance of a 4%+ rise", conf: "chanceUp4" },
  { key: "up2", label: "Steady Rise", hint: "Chance of a 2–4% rise", conf: "chanceBand" },
  { key: "positive", label: "Positive Signal", hint: "Chance of a 2%+ rise", conf: "chanceUp2" },
];

const EVENT_LABELS = {
  results: "Results",
  order: "Order win",
  rating: "Broker view",
  corporate_action: "Corporate action",
  fund_raising: "Stake / funds",
  management: "Management",
  legal: "Legal / regulator",
  deal: "Deal / JV",
  other: "News",
};

const FLOW = [
  { icon: "📰", title: "News", text: "Yahoo Finance + Google News, every liquid stock" },
  { icon: "🤖", title: "AI reads", text: "About this company? Good or bad? How big?" },
  { icon: "📊", title: "News score", text: "+ for good news, − for bad, bigger news counts more" },
  { icon: "🎯", title: "Model view", text: "Our prediction: likely to rise or fall" },
  { icon: "✅", title: "Match", text: "News supports the prediction, or goes against it" },
];

function Flow({ coverage }) {
  return (
    <div className="mt-6 grid grid-cols-1 gap-2 sm:grid-cols-5">
      {FLOW.map((step, i) => (
        <div key={step.title} className="relative flex items-start gap-3 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900 sm:flex-col sm:items-center sm:text-center">
          <div className="text-3xl leading-none" aria-hidden="true">{step.icon}</div>
          <div>
            <div className="text-sm font-semibold">{step.title}</div>
            <div className="text-xs text-slate-500 dark:text-slate-400">{step.text}</div>
            {i === 0 && coverage && (
              <div className="mt-1 text-xs font-medium text-slate-700 dark:text-slate-300">{coverage.headlines} headlines</div>
            )}
            {i === 1 && coverage && (
              <div className="mt-1 text-xs font-medium text-slate-700 dark:text-slate-300">{coverage.relevant} about the company</div>
            )}
          </div>
          {i < FLOW.length - 1 && (
            <span className="absolute -right-2 top-1/2 hidden -translate-y-1/2 text-slate-300 sm:block dark:text-slate-600" aria-hidden="true">
              ▶
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

function ScoreBadge({ score }) {
  if (score == null) return <span className="text-slate-400">—</span>;
  const cls =
    score > 0
      ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300"
      : score < 0
        ? "bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300"
        : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300";
  return <span className={`inline-block rounded-md px-2 py-0.5 text-sm font-semibold ${cls}`}>{score > 0 ? `+${score}` : score}</span>;
}

function SupportTag({ support, score, modelView }) {
  if (support === "supports")
    return <span className="rounded-md bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200">✅ News supports</span>;
  if (support === "against")
    return <span className="rounded-md bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-900 dark:text-amber-200">⚠️ News against</span>;
  if (score == null) return <span className="text-xs text-slate-400">No news</span>;
  if (score === 0) return <span className="text-xs text-slate-400">Mixed / neutral news</span>;
  return <span className="text-xs text-slate-400">{modelView ? "" : "Model: no clear view"}</span>;
}

function Headlines({ items }) {
  if (!items?.length) return <p className="text-xs italic text-slate-500">No headline about this company in the window.</p>;
  return (
    <ul className="space-y-1.5">
      {items.map((h) => (
        <li key={h.title} className="flex gap-2 text-sm">
          <span className={h.sentiment === "positive" ? "text-emerald-600" : h.sentiment === "negative" ? "text-red-600" : "text-slate-400"} aria-hidden="true">
            {h.sentiment === "positive" ? "▲" : h.sentiment === "negative" ? "▼" : "•"}
          </span>
          <span>
            {h.url ? (
              <a href={h.url} target="_blank" rel="noreferrer noopener" className="hover:underline">
                {h.title}
              </a>
            ) : (
              h.title
            )}
            <span className="ml-2 text-xs text-slate-500">
              {EVENT_LABELS[h.eventType] || "News"} · impact {h.impact}/3{h.publisher ? ` · ${h.publisher}` : ""}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function Row({ r, cols, open, onToggle }) {
  return (
    <>
      <tr className="cursor-pointer border-b border-slate-100 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-900" onClick={onToggle}>
        {cols.map((c) => (
          <td key={c.key} className={`px-2 py-2 ${c.right ? "text-right" : ""}`}>
            {c.cell(r)}
          </td>
        ))}
        <td className="px-2 py-2 text-right text-slate-400" aria-hidden="true">{open ? "▴" : "▾"}</td>
      </tr>
      {open && (
        <tr className="border-b border-slate-100 bg-slate-50 dark:border-slate-800 dark:bg-slate-900">
          <td colSpan={cols.length + 1} className="px-4 py-3">
            <Headlines items={r.headlines} />
          </td>
        </tr>
      )}
    </>
  );
}

function StockTable({ rows, cols, empty }) {
  const [open, setOpen] = useState(null);
  if (!rows?.length) return <p className="mt-3 text-sm italic text-slate-500">{empty}</p>;
  return (
    <div className="mt-3 overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-left text-slate-500 dark:border-slate-700 dark:text-slate-400">
            {cols.map((c) => (
              <th key={c.key} className={`px-2 py-2 font-medium ${c.right ? "text-right" : ""}`} title={c.tip}>
                {c.head}
                {c.tip && <span className="ml-1 text-slate-400">ⓘ</span>}
              </th>
            ))}
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <Row key={r.symbol} r={r} cols={cols} open={open === r.symbol} onToggle={() => setOpen(open === r.symbol ? null : r.symbol)} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

const stockCol = {
  key: "stock",
  head: "Stock",
  cell: (r) => (
    <>
      <div className="font-semibold">{r.symbol}</div>
      {r.company && <div className="text-xs text-slate-500">{r.company}</div>}
    </>
  ),
};
const scoreCol = {
  key: "score",
  head: "News score",
  right: true,
  tip: "The 3 biggest good headlines add 1–3 each, the 3 biggest bad ones take away 1–3 each, so −9 to +9. Only news about the company itself.",
  cell: (r) => <ScoreBadge score={r.newsScore} />,
};
const supportCol = {
  key: "support",
  head: "News vs model",
  tip: "✅ news points the same way as the prediction; ⚠️ news points the other way.",
  cell: (r) => <SupportTag support={r.support} score={r.newsScore} modelView={r.modelView} />,
};
const expectedCol = {
  key: "expected",
  head: "Model expects",
  right: true,
  tip: "The model's estimate of the next session's move.",
  cell: (r) => <span className={tone(r.expected)}>{signed(r.expected)}</span>,
};

function NewsReport() {
  const [day, setDay] = useState("");
  const [tab, setTab] = useState("up4");
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let ignore = false;
    axios
      .get("/api/predictions/news-report", { params: day ? { day } : {} })
      .then(({ data }) => {
        if (ignore) return;
        if (data.success) {
          setData(data);
          setError(null);
        } else setError(data.message || "Could not load the report.");
      })
      .catch((err) => !ignore && setError(err.response?.data?.message || "Could not load the report."));
    return () => {
      ignore = true;
    };
  }, [day]);

  const list = LISTS.find((l) => l.key === tab);
  const listCols = [
    { key: "rank", head: "#", cell: (r) => <span className="text-slate-400">{r.rank}</span> },
    stockCol,
    {
      key: "chance",
      head: list.hint,
      right: true,
      cell: (r) => <span className="font-semibold text-blue-700 dark:text-blue-400">{r[list.conf] == null ? "—" : `${r[list.conf].toFixed(1)}%`}</span>,
    },
    expectedCol,
    scoreCol,
    supportCol,
  ];
  const newsCols = [stockCol, scoreCol, { ...expectedCol }, supportCol];

  return (
    <div className="mx-auto max-w-6xl p-4 text-slate-900 sm:p-8 dark:text-slate-100">
      <h1 className="text-3xl font-semibold">News Report</h1>
      <p className="mt-2 max-w-3xl text-sm text-slate-500 dark:text-slate-400">
        Every day we read the news on all liquid NSE stocks (₹20 crore+ a day) and check whether it agrees with our prediction. Click a stock
        to see its headlines.
      </p>

      <Flow coverage={data?.coverage} />

      <div className="mt-6 flex flex-wrap items-center gap-3">
        {data?.forDay && (
          <span className="rounded-lg bg-slate-900 px-3 py-1.5 text-sm font-medium text-white dark:bg-slate-100 dark:text-slate-900">
            Prediction for {formatDay(data.forDay)}
          </span>
        )}
        {data?.coverage && (
          <>
            <span className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm dark:border-slate-700">
              {data.coverage.stocksWithNews > 0 ? "✓" : "✗"} News on {data.coverage.stocksWithNews} of {data.liquidCount} stocks
            </span>
            <span className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm dark:border-slate-700">
              {data.whatsappSent ? "✓ WhatsApp sent" : "WhatsApp not sent yet"}
            </span>
          </>
        )}
        {data?.days?.length > 0 && (
          <select
            aria-label="Prediction day"
            value={day || data.day || ""}
            onChange={(e) => setDay(e.target.value)}
            className="ml-auto rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
          >
            {data.days.map((d) => (
              <option key={d} value={d}>
                Made after {formatDay(d)} close
              </option>
            ))}
          </select>
        )}
      </div>

      {error && <p className="mt-4 text-sm text-red-600">{error}</p>}
      {data && !data.day && <p className="mt-6 text-sm italic text-slate-500">No predictions yet.</p>}

      {data?.day && (
        <>
          <section className="mt-6 rounded-xl border border-slate-200 p-4 dark:border-slate-700">
            <h2 className="text-lg font-semibold">Model picks + news</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              The lists we send on WhatsApp. On these, news supports {data.supportCounts.supports} and goes against {data.supportCounts.against}.
            </p>
            <div className="mt-3 flex flex-wrap gap-2" role="tablist">
              {LISTS.map((l) => (
                <button
                  key={l.key}
                  type="button"
                  role="tab"
                  aria-selected={tab === l.key}
                  onClick={() => setTab(l.key)}
                  className={`rounded-lg border px-3 py-1.5 text-sm ${
                    tab === l.key
                      ? "border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-900"
                      : "border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900"
                  }`}
                >
                  {l.label} ({data.lists[l.key]?.length ?? 0})
                </button>
              ))}
            </div>
            <StockTable rows={data.lists[tab]} cols={listCols} empty="No stock met the threshold for this list." />
          </section>

          <div className="mt-6 grid gap-4 lg:grid-cols-2">
            <section className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
              <h2 className="text-lg font-semibold">📈 Best news today</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">Liquid stocks with the highest news score.</p>
              <StockTable rows={data.bestNews} cols={newsCols} empty="No stock with good news in this window." />
            </section>
            <section className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
              <h2 className="text-lg font-semibold">📉 Worst news today</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">Liquid stocks with the lowest news score.</p>
              <StockTable rows={data.worstNews} cols={newsCols} empty="No stock with bad news in this window." />
            </section>
          </div>

          <p className="mt-6 rounded-xl bg-slate-50 p-4 text-xs text-slate-600 dark:bg-slate-900 dark:text-slate-400">
            <b>How to read this.</b> News window: from the close before {formatDay(data.day)} to the open on {formatDay(data.forDay)}. Headlines
            that only report a price move, sector news and lists of many stocks are left out. The model does not use news yet: this report is a
            test, and after a few months we will check whether picks the news supported really did better. Not investment advice.
          </p>
        </>
      )}
    </div>
  );
}

export default NewsReport;
