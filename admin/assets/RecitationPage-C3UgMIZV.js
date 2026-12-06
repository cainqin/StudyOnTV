import { b as useQueryClient, u as useQuery, d as useMutation, j as jsxRuntimeExports, P as Panel, B as BookOpenCheck, R as Row, e as Button, f as Plus, T as Trash2, g as Play, h as RotateCcw, D as Dialog, i as DialogContent, k as DialogHeader, l as DialogTitle, m as DialogDescription, L as Label, I as Input, n as Textarea, o as DialogFooter, r as recordingUrl, t as toast, a as api } from './index-DOhGWyzL.js';
import { b as reactExports } from './charts-BjSPfIWx.js';

const empty = { id: "", title: "", grade: "", unit: "", content: "", translation: "" };
function RecitationPage({ sessionId }) {
  const client = useQueryClient();
  const texts = useQuery({ queryKey: ["english-texts", sessionId], queryFn: () => api("/api/english/texts?all=1") });
  const stats = useQuery({ queryKey: ["english-stats", sessionId], queryFn: () => api("/api/english/stats") });
  const [selected, setSelected] = reactExports.useState("");
  const [editing, setEditing] = reactExports.useState(null);
  const [audio, setAudio] = reactExports.useState("");
  const recordings = useQuery({
    queryKey: ["english-recordings", sessionId, selected],
    queryFn: () => api("/api/english/recordings?textId=" + encodeURIComponent(selected)),
    enabled: !!selected
  });
  const save = useMutation({
    mutationFn: (body) => api("/api/english/texts", "POST", body),
    onSuccess: () => {
      setEditing(null);
      client.invalidateQueries({ queryKey: ["english-texts", sessionId] });
      client.invalidateQueries({ queryKey: ["english-stats", sessionId] });
      toast.success("课文已保存");
    },
    onError: (e) => toast.error(e.message)
  });
  const del = useMutation({
    mutationFn: (id) => api("/api/english/texts/" + encodeURIComponent(id), "DELETE"),
    onSuccess: () => {
      setSelected("");
      client.invalidateQueries({ queryKey: ["english-texts", sessionId] });
      client.invalidateQueries({ queryKey: ["english-stats", sessionId] });
      toast.success("课文已删除");
    },
    onError: (e) => toast.error(e.message)
  });
  const review = useMutation({
    mutationFn: ({ id, value }) => api("/api/english/recordings/" + id + "/review", "POST", { review: value }),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: ["english-recordings", sessionId, selected] });
      toast.success("已标记");
    },
    onError: (e) => toast.error(e.message)
  });
  const delRec = useMutation({
    mutationFn: (id) => api("/api/english/recordings/" + encodeURIComponent(id), "DELETE"),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: ["english-recordings", sessionId, selected] });
      toast.success("录音已删除");
    },
    onError: (e) => toast.error(e.message)
  });
  async function play(id) {
    try {
      const url = await recordingUrl(id);
      setAudio(url);
    } catch (e) {
      toast.error(e.message);
    }
  }
  const items = texts.data?.items || [];
  const selectedText = items.find((t) => t.id === selected);
  const recs = recordings.data?.items || [];
  return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "sections", children: [
    /* @__PURE__ */ jsxRuntimeExports.jsxs(Panel, { title: "英语背诵", icon: BookOpenCheck, children: [
      /* @__PURE__ */ jsxRuntimeExports.jsx(Row, { title: "课文数", note: `朗读完成 ${stats.data?.readDone || 0} · 背诵完成 ${stats.data?.reciteDone || 0} · 全文完成 ${stats.data?.fullDone || 0}`, children: /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "text-sm text-muted-foreground", children: [
        stats.data?.texts || 0,
        " 篇"
      ] }) }),
      /* @__PURE__ */ jsxRuntimeExports.jsx(Row, { title: "新增课文", note: "手动填写英文原文和中文翻译；逐句在朗读/背诵时自动拆分", children: /* @__PURE__ */ jsxRuntimeExports.jsxs(Button, { size: "sm", onClick: () => setEditing({ ...empty }), children: [
        /* @__PURE__ */ jsxRuntimeExports.jsx(Plus, {}),
        "新增课文"
      ] }) })
    ] }),
    /* @__PURE__ */ jsxRuntimeExports.jsx(Panel, { title: "课文列表", icon: BookOpenCheck, children: !items.length ? /* @__PURE__ */ jsxRuntimeExports.jsx("p", { className: "empty-state", children: "还没有英语课文。" }) : items.map((t) => /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "setting-row", children: [
      /* @__PURE__ */ jsxRuntimeExports.jsxs("button", { type: "button", className: "text-left min-w-0 flex-1", onClick: () => setSelected(selected === t.id ? "" : t.id), children: [
        /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "text-sm font-medium", children: t.title }),
        /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "text-xs text-muted-foreground", children: [
          t.grade,
          t.unit ? " · " + t.unit : ""
        ] })
      ] }),
      /* @__PURE__ */ jsxRuntimeExports.jsx(Button, { size: "sm", variant: "ghost", onClick: () => setEditing(t), children: "编辑" }),
      /* @__PURE__ */ jsxRuntimeExports.jsx(Button, { size: "sm", variant: "ghost", className: "text-destructive", onClick: () => {
        if (confirm("删除这篇课文及其录音？")) del.mutate(t.id);
      }, children: /* @__PURE__ */ jsxRuntimeExports.jsx(Trash2, {}) })
    ] }, t.id)) }),
    selectedText && /* @__PURE__ */ jsxRuntimeExports.jsxs(Panel, { title: "录音 · " + selectedText.title, icon: BookOpenCheck, children: [
      /* @__PURE__ */ jsxRuntimeExports.jsxs("p", { className: "text-xs text-muted-foreground mb-2", children: [
        selectedText.content.slice(0, 120),
        "…"
      ] }),
      !recs.length ? /* @__PURE__ */ jsxRuntimeExports.jsx("p", { className: "empty-state", children: "还没有录音。" }) : recs.map((r) => /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "setting-row", children: [
        /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "min-w-0 flex-1", children: [
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "text-sm", children: [
            r.mode === "read" ? "朗读" : r.scope === "full" ? "全文背诵" : "逐句背诵",
            r.sentenceIndex >= 0 ? " · 第 " + (r.sentenceIndex + 1) + " 句" : ""
          ] }),
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "text-xs text-muted-foreground", children: [
            Math.round((r.durationMs || 0) / 1e3),
            " 秒",
            r.parentReview ? " · " + (r.parentReview === "redo" ? "需重背" : "已确认") : ""
          ] })
        ] }),
        /* @__PURE__ */ jsxRuntimeExports.jsx(Button, { size: "sm", variant: "outline", onClick: () => play(r.id), children: /* @__PURE__ */ jsxRuntimeExports.jsx(Play, {}) }),
        /* @__PURE__ */ jsxRuntimeExports.jsxs(Button, { size: "sm", variant: "ghost", onClick: () => review.mutate({ id: r.id, value: r.parentReview === "redo" ? "ok" : "redo" }), children: [
          /* @__PURE__ */ jsxRuntimeExports.jsx(RotateCcw, {}),
          r.parentReview === "redo" ? "确认" : "需重背"
        ] }),
        /* @__PURE__ */ jsxRuntimeExports.jsx(Button, { size: "sm", variant: "ghost", className: "text-destructive", onClick: () => {
          if (confirm("删除这条录音？")) delRec.mutate(r.id);
        }, children: /* @__PURE__ */ jsxRuntimeExports.jsx(Trash2, {}) })
      ] }, r.id))
    ] }),
    audio && /* @__PURE__ */ jsxRuntimeExports.jsx("audio", { controls: true, src: audio, className: "w-full mt-2" }),
    /* @__PURE__ */ jsxRuntimeExports.jsx(Dialog, { open: !!editing, onOpenChange: (v) => {
      if (!v) setEditing(null);
    }, children: /* @__PURE__ */ jsxRuntimeExports.jsxs(DialogContent, { className: "max-w-xl", children: [
      /* @__PURE__ */ jsxRuntimeExports.jsxs(DialogHeader, { children: [
        /* @__PURE__ */ jsxRuntimeExports.jsx(DialogTitle, { children: editing?.id ? "编辑课文" : "新增课文" }),
        /* @__PURE__ */ jsxRuntimeExports.jsx(DialogDescription, { children: "英文原文用于朗读/背诵，中文翻译用于提示。" })
      ] }),
      /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "space-y-3", children: [
        /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "grid grid-cols-3 gap-2", children: [
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { children: [
            /* @__PURE__ */ jsxRuntimeExports.jsx(Label, { children: "标题" }),
            /* @__PURE__ */ jsxRuntimeExports.jsx(Input, { value: editing?.title || "", onChange: (e) => setEditing({ ...editing, title: e.target.value }), placeholder: "Unit 1 My School" })
          ] }),
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { children: [
            /* @__PURE__ */ jsxRuntimeExports.jsx(Label, { children: "年级" }),
            /* @__PURE__ */ jsxRuntimeExports.jsx(Input, { value: editing?.grade || "", onChange: (e) => setEditing({ ...editing, grade: e.target.value }), placeholder: "五年级" })
          ] }),
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { children: [
            /* @__PURE__ */ jsxRuntimeExports.jsx(Label, { children: "单元" }),
            /* @__PURE__ */ jsxRuntimeExports.jsx(Input, { value: editing?.unit || "", onChange: (e) => setEditing({ ...editing, unit: e.target.value }), placeholder: "Unit 1" })
          ] })
        ] }),
        /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { children: [
          /* @__PURE__ */ jsxRuntimeExports.jsx(Label, { children: "英文原文" }),
          /* @__PURE__ */ jsxRuntimeExports.jsx(Textarea, { rows: 8, value: editing?.content || "", onChange: (e) => setEditing({ ...editing, content: e.target.value }), placeholder: "Welcome to my school. ..." })
        ] }),
        /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { children: [
          /* @__PURE__ */ jsxRuntimeExports.jsx(Label, { children: "中文翻译" }),
          /* @__PURE__ */ jsxRuntimeExports.jsx(Textarea, { rows: 5, value: editing?.translation || "", onChange: (e) => setEditing({ ...editing, translation: e.target.value }), placeholder: "欢迎来到我的学校……" })
        ] })
      ] }),
      /* @__PURE__ */ jsxRuntimeExports.jsxs(DialogFooter, { children: [
        /* @__PURE__ */ jsxRuntimeExports.jsx(Button, { variant: "outline", onClick: () => setEditing(null), children: "取消" }),
        /* @__PURE__ */ jsxRuntimeExports.jsx(Button, { disabled: save.isPending || !editing?.title || !editing?.content, onClick: () => save.mutate(editing), children: "保存" })
      ] })
    ] }) })
  ] });
}

export { RecitationPage as default };
