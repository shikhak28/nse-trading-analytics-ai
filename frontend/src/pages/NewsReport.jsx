import { Fragment, useEffect, useMemo, useState } from "react";
import axios from "axios";
import { formatDay } from "../utils/tradingDays";

// News Report: every liquid NSE company's news for one day (Yahoo Finance +
// Google News headlines, read by AI), ranked by news score. On top, the news
// on the companies in our latest pick lists (/api/predictions/news-report).

const EVENT_LABELS = {
  results: "Results",
  order: "Order win",
  rating: "Broker view",
  corporate_action: "Corporate action",
  fund_raising: "Stake / funds",
  management: "Management",
  legal: "Legal / regulator",
  deal: "Deal / JV",
  other: "Other news",
};

const FLOW = [
  { icon: "📰", title: "Collect", text: "Headlines for every liquid stock from Yahoo Finance and Google News" },
  { icon: "🤖", title: "AI reads", text: "Is it about this company? Good or bad? How big?" },
  { icon: "📊", title: "Score", text: "3 biggest good headlines add 1–3 each, 3 biggest bad ones take away" },
  { icon: "🏆", title: "Rank", text: "All companies from best news to worst" },
];

const FILTERS = [
  { key: "all", label: "All" },
  { key: "good", label: "▲ Good news" },
  { key: "bad", label: "▼ Bad news" },
  { key: "mixed", label: "• Mixed / neutral" },
];

function Flow({ coverage }) {
  const counts = coverage && [`${coverage.headlines} headlines`, `${coverage.relevant} about the company`, null, `${coverage.companies} companies`];
  return (
    <div className="mt-6 grid grid-cols-1 gap-2 sm:grid-cols-4">
      {FLOW.map((step, i) => (
        <div
          key={step.title}
          className="relative flex items-start gap-3 rounded-xl border border-slate-200 bg-white p-3 sm:flex-col sm:items-center sm:text-center dark:border-slate-700 dark:bg-slate-900"
        >
          <div className="text-3xl leading-none" aria-hidden="true">
            {step.icon}
          </div>
          <div>
            <div className="text-sm font-semibold">{step.title}</div>
            <div className="text-xs text-slate-500 dark:text-slate-400">{step.text}</div>
            {counts?.[i] && <div className="mt-1 text-xs font-medium text-slate-700 dark:text-slate-300">{counts[i]}</div>}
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
  const cls =
    score > 0
      ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300"
      : score < 0
        ? "bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300"
        : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300";
  return <span className={`inline-block min-w-10 rounded-md px-2 py-0.5 text-center text-sm font-semibold ${cls}`}>{score > 0 ? `+${score}` : score}</span>;
}

// Good / bad / neutral headline counts as a small stacked bar.
function Mix({ r }) {
  const total = r.total || 1;
  return (
    <div className="flex items-center gap-2">
      <div className="flex h-2 w-24 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" aria-hidden="true">
        <div className="bg-emerald-500" style={{ width: `${(100 * r.positive) / total}%` }} />
        <div className="bg-slate-300 dark:bg-slate-600" style={{ width: `${(100 * r.neutral) / total}%` }} />
        <div className="bg-red-500" style={{ width: `${(100 * r.negative) / total}%` }} />
      </div>
      <span className="text-xs text-slate-500">
        <span className="text-emerald-600">{r.positive}▲</span> · {r.neutral} · <span className="text-red-600">{r.negative}▼</span>
      </span>
    </div>
  );
}

// News vs the model's view of the next session.
function ModelCell({ r }) {
  const view =
    r.modelView === "up" ? (
      <span className="text-emerald-700 dark:text-emerald-400">Model: rise</span>
    ) : r.modelView === "down" ? (
      <span className="text-red-700 dark:text-red-400">Model: fall</span>
    ) : (
      <span className="text-slate-400">Model: no clear view</span>
    );
  return (
    <div className="flex flex-col gap-1 text-xs">
      {r.support === "supports" && (
        <span className="w-fit rounded-md bg-emerald-100 px-2 py-0.5 font-medium text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200">✅ News supports</span>
      )}
      {r.support === "against" && (
        <span className="w-fit rounded-md bg-amber-100 px-2 py-0.5 font-medium text-amber-800 dark:bg-amber-900 dark:text-amber-200">⚠️ News against</span>
      )}
      {view}
    </div>
  );
}

function Headlines({ items }) {
  return (
    <ul className="space-y-1.5">
      {items.map((h) => (
        <li key={h.title} className="flex gap-2 text-sm">
          <span
            className={h.sentiment === "positive" ? "text-emerald-600" : h.sentiment === "negative" ? "text-red-600" : "text-slate-400"}
            aria-hidden="true"
          >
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

const PICK_LISTS = [
  { key: "up2", title: "Steady Rise", conf: "chanceBand", label: "Chance 2–4%" },
  { key: "up4", title: "Big Jump", conf: "chanceUp4", label: "Chance 4%+" },
  { key: "positive", title: "Positive Signal", conf: "chanceUp2", label: "Chance 2%+" },
];

// The news on each company in the pick lists of one prediction: from the
// close before the prediction day to the open it is for, weekend included.
function PicksNews({ day }) {
  const [report, setReport] = useState(null);
  const [list, setList] = useState("up2");
  const [open, setOpen] = useState(null);

  useEffect(() => {
    let ignore = false;
    axios
      .get("/api/predictions/news-report", { params: day ? { day } : {} })
      .then(({ data }) => !ignore && setReport(data.success ? data : null))
      .catch(() => !ignore && setReport(null));
    return () => {
      ignore = true;
    };
  }, [day]);

  const lists = PICK_LISTS.filter((l) => report?.lists?.[l.key]?.length);
  if (!lists.length) return null;
  const current = lists.find((l) => l.key === list) || lists[0];
  const rows = report.lists[current.key];
  const withNews = rows.filter((r) => r.headlines.length);

  return (
    <section className="mt-6 rounded-xl border border-slate-200 p-4 dark:border-slate-700">
      <h2 className="text-lg font-semibold">📌 News on our top picks</h2>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
        Prediction for <b>{formatDay(report.forDay)}</b> (made after the close on {formatDay(report.day)}). News from 3:30 PM IST on the day before
        to the 9:15 AM open, weekend included.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {lists.map((l) => (
          <button
            key={l.key}
            type="button"
            aria-pressed={current.key === l.key}
            onClick={() => {
              setList(l.key);
              setOpen(null);
            }}
            className={`rounded-lg border px-3 py-1.5 text-sm ${
              current.key === l.key
                ? "border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-900"
                : "border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900"
            }`}
          >
            {l.title} ({report.lists[l.key].length})
          </button>
        ))}
        <span className="ml-auto text-sm text-slate-600 dark:text-slate-300">
          📰 {withNews.length} of {rows.length} have news · ✅ {rows.filter((r) => r.support === "supports").length} supports · ⚠️{" "}
          {rows.filter((r) => r.support === "against").length} against
        </span>
      </div>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500 dark:border-slate-700 dark:text-slate-400">
              <th className="px-2 py-2 font-medium">#</th>
              <th className="px-2 py-2 font-medium">Company</th>
              <th className="px-2 py-2 text-right font-medium">{current.label}</th>
              <th className="px-2 py-2 text-center font-medium">News score</th>
              <th className="px-2 py-2 font-medium">News vs pick</th>
              <th className="px-2 py-2 font-medium">Biggest headline</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const has = r.headlines.length > 0;
              const isOpen = open === r.symbol;
              return (
                <Fragment key={r.symbol}>
                  <tr
                    className={`border-b border-slate-100 dark:border-slate-800 ${has ? "cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-900" : ""}`}
                    onClick={() => has && setOpen(isOpen ? null : r.symbol)}
                  >
                    <td className="px-2 py-2 text-slate-400">{r.rank}</td>
                    <td className="px-2 py-2">
                      <div className="font-semibold">{r.symbol}</div>
                      <div className="text-xs text-slate-500">{r.company}</div>
                    </td>
                    <td className="px-2 py-2 text-right tabular-nums">{r[current.conf] != null ? `${r[current.conf]}%` : "—"}</td>
                    <td className="px-2 py-2 text-center">{has ? <ScoreBadge score={r.newsScore} /> : <span className="text-xs text-slate-400">No news</span>}</td>
                    <td className="px-2 py-2 text-xs">
                      {r.support === "supports" && (
                        <span className="rounded-md bg-emerald-100 px-2 py-0.5 font-medium text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200">✅ Supports</span>
                      )}
                      {r.support === "against" && (
                        <span className="rounded-md bg-amber-100 px-2 py-0.5 font-medium text-amber-800 dark:bg-amber-900 dark:text-amber-200">⚠️ Against</span>
                      )}
                      {has && !r.support && <span className="text-slate-400">Neutral news</span>}
                    </td>
                    <td className="max-w-md truncate px-2 py-2 text-xs text-slate-600 dark:text-slate-300" title={r.headlines[0]?.title}>
                      {r.headlines[0]?.title || ""}
                    </td>
                    <td className="px-2 py-2 text-right text-slate-400" aria-hidden="true">
                      {has ? (isOpen ? "▴" : "▾") : ""}
                    </td>
                  </tr>
                  {isOpen && (
                    <tr className="border-b border-slate-100 bg-slate-50 dark:border-slate-800 dark:bg-slate-900">
                      <td colSpan={7} className="px-4 py-3">
                        <Headlines items={r.headlines} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-slate-500">
        ✅ Supports = good news on a stock we expect to rise. ⚠️ Against = bad news on it. The model does not read news yet; this is to help you
        judge each pick.
      </p>
    </section>
  );
}

function NewsReport() {
  const [day, setDay] = useState("");
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [filter, setFilter] = useState("all");
  const [event, setEvent] = useState("");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(null);

  useEffect(() => {
    let ignore = false;
    axios
      .get("/api/predictions/news-ranking", { params: day ? { day } : {} })
      .then(({ data }) => {
        if (ignore) return;
        if (data.success) {
          setData(data);
          setError(null);
        } else setError(data.message || "Could not load the news.");
      })
      .catch((err) => !ignore && setError(err.response?.data?.message || "Could not load the news."));
    return () => {
      ignore = true;
    };
  }, [day]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data?.rows || []).filter(
      (r) =>
        (filter === "all" || (filter === "good" && r.score > 0) || (filter === "bad" && r.score < 0) || (filter === "mixed" && r.score === 0)) &&
        (!event || r.events[event]) &&
        (!q || r.symbol.toLowerCase().includes(q) || (r.company || "").toLowerCase().includes(q)),
    );
  }, [data, filter, event, query]);

  const counts = useMemo(() => {
    const all = data?.rows || [];
    return { all: all.length, good: all.filter((r) => r.score > 0).length, bad: all.filter((r) => r.score < 0).length, mixed: all.filter((r) => r.score === 0).length };
  }, [data]);

  return (
    <div className="mx-auto max-w-6xl p-4 text-slate-900 sm:p-8 dark:text-slate-100">
      <h1 className="text-3xl font-semibold">News Report</h1>
      <p className="mt-2 max-w-3xl text-sm text-slate-500 dark:text-slate-400">
        The day's news on every liquid NSE company (₹20 crore+ traded a day), ranked from the best news to the worst. Click a company to read
        its headlines.
      </p>

      <Flow coverage={data?.coverage} />

      <PicksNews day={day} />

      <div className="mt-6 flex flex-wrap items-center gap-3">
        {data?.day && (
          <span className="rounded-lg bg-slate-900 px-3 py-1.5 text-sm font-medium text-white dark:bg-slate-100 dark:text-slate-900">
            News for {formatDay(data.day)}
          </span>
        )}
        {data?.coverage && (
          <span className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm dark:border-slate-700">
            {data.coverage.companies} of {data.liquidCount} companies had news
          </span>
        )}
        {data?.day && (
          <span className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm dark:border-slate-700">
            {data.prediction
              ? `Model view: prediction for ${formatDay(data.prediction.forDay)} · ✅ ${data.supportCounts.supports} · ⚠️ ${data.supportCounts.against}`
              : "Model view after the evening run"}
          </span>
        )}
        {data?.days?.length > 0 && (
          <select
            aria-label="News day"
            value={day || data.day || ""}
            onChange={(e) => {
              setDay(e.target.value);
              setOpen(null);
            }}
            className="ml-auto rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
          >
            {data.days.map((d) => (
              <option key={d} value={d}>
                {formatDay(d)}
              </option>
            ))}
          </select>
        )}
      </div>

      {error && <p className="mt-4 text-sm text-red-600">{error}</p>}
      {data && !data.day && <p className="mt-6 text-sm italic text-slate-500">No news collected yet.</p>}

      {data?.day && (
        <section className="mt-6 rounded-xl border border-slate-200 p-4 dark:border-slate-700">
          <div className="flex flex-wrap items-center gap-2">
            {FILTERS.map((f) => (
              <button
                key={f.key}
                type="button"
                aria-pressed={filter === f.key}
                onClick={() => setFilter(f.key)}
                className={`rounded-lg border px-3 py-1.5 text-sm ${
                  filter === f.key
                    ? "border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-900"
                    : "border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900"
                }`}
              >
                {f.label} ({counts[f.key]})
              </button>
            ))}
            <select
              aria-label="News type"
              value={event}
              onChange={(e) => setEvent(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
            >
              <option value="">All news types</option>
              {Object.entries(EVENT_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search company"
              aria-label="Search company"
              className="ml-auto w-48 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>

          {rows.length === 0 ? (
            <p className="mt-4 text-sm italic text-slate-500">No company matches.</p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-slate-500 dark:border-slate-700 dark:text-slate-400">
                    <th className="px-2 py-2 font-medium">Rank</th>
                    <th className="px-2 py-2 font-medium">Company</th>
                    <th
                      className="px-2 py-2 text-center font-medium"
                      title="The 3 biggest good headlines add 1–3 each, the 3 biggest bad ones take away 1–3 each: −9 to +9."
                    >
                      News score <span className="text-slate-400">ⓘ</span>
                    </th>
                    <th className="px-2 py-2 font-medium">Good · neutral · bad</th>
                    <th className="px-2 py-2 font-medium">Main news</th>
                    {data.prediction && (
                      <th
                        className="px-2 py-2 font-medium"
                        title="Our prediction for the next session. Rise / fall = the top / bottom third of liquid stocks by expected move."
                      >
                        News vs model <span className="text-slate-400">ⓘ</span>
                      </th>
                    )}
                    <th className="px-2 py-2 font-medium">Top headline</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <FragmentRow
                      key={r.symbol}
                      r={r}
                      showModel={!!data.prediction}
                      open={open === r.symbol}
                      onToggle={() => setOpen(open === r.symbol ? null : r.symbol)}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {data?.window && (
        <p className="mt-6 rounded-xl bg-slate-50 p-4 text-xs text-slate-600 dark:bg-slate-900 dark:text-slate-400">
          <b>How to read this.</b> News for {formatDay(data.day)} = headlines from 3:30 PM IST on the day before to 3:30 PM IST on{" "}
          {formatDay(data.day)}. Only news about the company itself counts: headlines that just report a price move, sector news and lists of
          many stocks are left out. Labels come from AI (Google Gemini) and can be wrong; click to read the headlines. "News vs model" is a test:
          the model does not use news yet, and we are checking whether stocks the news supported really did better. Not investment advice.
        </p>
      )}
    </div>
  );
}

function FragmentRow({ r, showModel, open, onToggle }) {
  return (
    <>
      <tr className="cursor-pointer border-b border-slate-100 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-900" onClick={onToggle}>
        <td className="px-2 py-2 text-slate-400">{r.rank}</td>
        <td className="px-2 py-2">
          <div className="font-semibold">{r.symbol}</div>
          <div className="text-xs text-slate-500">{r.company}</div>
        </td>
        <td className="px-2 py-2 text-center">
          <ScoreBadge score={r.score} />
        </td>
        <td className="px-2 py-2">
          <Mix r={r} />
        </td>
        <td className="px-2 py-2 text-xs">{EVENT_LABELS[r.mainEvent] || "—"}</td>
        {showModel && (
          <td className="px-2 py-2">
            <ModelCell r={r} />
          </td>
        )}
        <td className="max-w-md truncate px-2 py-2 text-xs text-slate-600 dark:text-slate-300" title={r.headlines[0]?.title}>
          {r.headlines[0]?.title}
        </td>
        <td className="px-2 py-2 text-right text-slate-400" aria-hidden="true">
          {open ? "▴" : "▾"}
        </td>
      </tr>
      {open && (
        <tr className="border-b border-slate-100 bg-slate-50 dark:border-slate-800 dark:bg-slate-900">
          <td colSpan={showModel ? 8 : 7} className="px-4 py-3">
            <Headlines items={r.headlines} />
          </td>
        </tr>
      )}
    </>
  );
}

export default NewsReport;
