import { c as createLucideIcon, u as useQuery, j as jsxRuntimeExports, P as Panel, C as ChartColumn, H as History, a as api } from './index-DOhGWyzL.js';
import { g as ResponsiveContainer, B as BarChart, C as CartesianGrid, X as XAxis, Y as YAxis, T as Tooltip, h as Bar } from './charts-BjSPfIWx.js';

/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */


const Timer = createLucideIcon("Timer", [
  ["line", { x1: "10", x2: "14", y1: "2", y2: "2", key: "14vaq8" }],
  ["line", { x1: "12", x2: "15", y1: "14", y2: "11", key: "17fdiu" }],
  ["circle", { cx: "12", cy: "14", r: "8", key: "1e1u0o" }]
]);

function duration(ms) {
  const total = Math.max(0, Math.round((ms || 0) / 1e3));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total % 3600 / 60);
  const seconds = total % 60;
  if (hours) return `${hours} 小时 ${minutes} 分`;
  if (minutes) return `${minutes} 分 ${String(seconds).padStart(2, "0")} 秒`;
  return `${seconds} 秒`;
}
const STATUS = {
  passed: "通过",
  retry_passed: "补考通过",
  failed: "未通过",
  abandoned: "中途退出"
};
function eventLabel(event) {
  const p = event.payload || {};
  switch (event.type) {
    case "challenge_attempt":
      return `挑战${STATUS[p.status] || "结束"} · ${p.target || p.answered || 0} 题 · ${duration(p.durationMs)}`;
    case "answer":
      return p.correct ? "答题正确" : "答题错误";
    case "quiz":
      return "完成任务";
    case "quiz_pass":
      return `解锁 ${p.minutes || 0} 分钟`;
    case "extra_added":
      return `加练池增加 ${p.count || 0} 题`;
    case "review_submitted":
      return "提交作答，等待批改";
    case "review_graded":
      return `作答评分 ${p.score || 0} 分`;
    case "question_added":
      return "新增题目";
    default:
      return event.type;
  }
}
function RecordsPage({ sessionId }) {
  const history = useQuery({ queryKey: ["history", sessionId], queryFn: () => api("/api/history?days=7"), refetchInterval: 15e3 });
  const events = useQuery({ queryKey: ["events", sessionId], queryFn: () => api("/api/events?limit=100"), refetchInterval: 1e4 });
  const attempts = useQuery({ queryKey: ["challenge-attempts", sessionId], queryFn: () => api("/api/challenge/attempts?days=7&limit=100"), refetchInterval: 15e3 });
  const days = history.data?.items || [];
  const items = attempts.data?.items || [];
  const summary = attempts.data?.summary || {};
  return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "sections", children: [
    /* @__PURE__ */ jsxRuntimeExports.jsx(Panel, { title: "最近 7 天使用时间", icon: ChartColumn, children: /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "h-56 w-full", children: /* @__PURE__ */ jsxRuntimeExports.jsx(ResponsiveContainer, { width: "100%", height: "100%", children: /* @__PURE__ */ jsxRuntimeExports.jsxs(BarChart, { data: days.slice().reverse(), margin: { left: -20, right: 4, top: 10, bottom: 0 }, children: [
      /* @__PURE__ */ jsxRuntimeExports.jsx(CartesianGrid, { stroke: "var(--border)", vertical: false }),
      /* @__PURE__ */ jsxRuntimeExports.jsx(XAxis, { dataKey: "label", tickLine: false, axisLine: false, tick: { fontSize: 12, fill: "var(--muted-foreground)" } }),
      /* @__PURE__ */ jsxRuntimeExports.jsx(YAxis, { tickLine: false, axisLine: false, tick: { fontSize: 12, fill: "var(--muted-foreground)" } }),
      /* @__PURE__ */ jsxRuntimeExports.jsx(Tooltip, { formatter: (v) => [Number(v).toFixed(1) + " 分钟", "使用时长"], contentStyle: { borderRadius: 14, border: "1px solid var(--border)", background: "var(--popover)", color: "var(--popover-foreground)" }, cursor: { fill: "var(--secondary)" } }),
      /* @__PURE__ */ jsxRuntimeExports.jsx(Bar, { dataKey: "watch", fill: "#066fd1", radius: [6, 6, 0, 0], maxBarSize: 40 })
    ] }) }) }) }),
    /* @__PURE__ */ jsxRuntimeExports.jsx(Panel, { title: "挑战用时（近 7 天）", icon: Timer, children: !items.length ? /* @__PURE__ */ jsxRuntimeExports.jsx("p", { className: "empty-state", children: "升级后完成挑战会记录用时。" }) : /* @__PURE__ */ jsxRuntimeExports.jsxs(jsxRuntimeExports.Fragment, { children: [
      /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "setting-row", children: [
        /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "text-sm", children: [
          "共 ",
          /* @__PURE__ */ jsxRuntimeExports.jsx("b", { children: summary.count || 0 }),
          " 次 · 总用时 ",
          /* @__PURE__ */ jsxRuntimeExports.jsx("b", { children: duration(summary.totalMs) }),
          " · 平均 ",
          /* @__PURE__ */ jsxRuntimeExports.jsx("b", { children: duration(summary.avgMs) })
        ] }),
        /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "text-xs text-muted-foreground", children: [
          "通过 ",
          summary.passed || 0,
          " 次 · 未通过 ",
          summary.failed || 0,
          " · 中途退出 ",
          summary.abandoned || 0
        ] })
      ] }),
      /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "divide-y", children: items.slice(0, 30).map((item, index) => /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "setting-row", children: [
        /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "min-w-0", children: [
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "text-sm", children: [
            /* @__PURE__ */ jsxRuntimeExports.jsx("b", { children: STATUS[item.status] || item.status }),
            /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "text-muted-foreground", children: [
              " · ",
              item.tierMinutes,
              " 分钟档 · ",
              item.correct || 0,
              "/",
              item.target || item.answered || 0,
              " 题"
            ] })
          ] }),
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "mt-0.5 text-xs text-muted-foreground", children: [
            "主答题 ",
            duration(item.mainDurationMs),
            item.retryDurationMs ? ` · 错题 ${duration(item.retryDurationMs)}` : ""
          ] })
        ] }),
        /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "shrink-0 text-end", children: [
          /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "text-sm font-medium", children: duration(item.durationMs) }),
          /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "text-xs text-muted-foreground", children: new Date(item.ts || item.finishedAt).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }) })
        ] })
      ] }, item.roundId || index)) })
    ] }) }),
    /* @__PURE__ */ jsxRuntimeExports.jsx(Panel, { title: "答题记录", icon: History, children: days.map((d) => /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "setting-row", children: [
      /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-sm", children: d.label }),
      /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "text-xs text-muted-foreground", children: [
        d.answered,
        " 题 · 正确率 ",
        d.accuracy,
        "% · 解锁 ",
        d.rounds,
        " 次",
        d.challengeCount ? ` · 挑战 ${d.challengeCount} 次/${duration((d.challengeMinutes || 0) * 6e4)}` : ""
      ] })
    ] }, d.label)) }),
    /* @__PURE__ */ jsxRuntimeExports.jsx(Panel, { title: "近期动态", icon: History, children: !events.data?.items?.length ? /* @__PURE__ */ jsxRuntimeExports.jsx("p", { className: "empty-state", children: "还没有记录" }) : events.data.items.slice(0, 20).map((e, i) => /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "setting-row", children: [
      /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-sm", children: eventLabel(e) }),
      /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-xs text-muted-foreground whitespace-nowrap", children: new Date(e.ts).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }) })
    ] }, i)) })
  ] });
}

export { RecordsPage as default };
