import { Action, Button, Form, Input, Panel, PanelHeading, Select, useToast } from "./ui";
import { ArrowLeft, Plus, RotateCcw, Trash2 } from "lucide-react";
import { z } from "zod";
import { useStoredValue } from "../hooks/useStoredValue";
import { useEffect, useRef, useState } from "react";
import { trialRows, trialTotals, type TrialDraft } from "../../domain/grade-trial";
import { describeSemester } from "../../domain/semester";
import { snapshots, getGradeTrial, saveGradeTrial } from "../api";
import { useApiQuery } from "../hooks/useApiQuery";
import "../grade-trial.css";

function currentTerm() {
  const now = new Date();
  const month = now.getMonth() + 1;
  const year = now.getFullYear() - (month < 8 ? 1 : 0);
  return year + "-" + (year + 1) + (month >= 2 && month < 8 ? "-2" : "-1");
}

function termLabel(code: string) {
  const { academicYear, season } = describeSemester(code, code);
  return season ? academicYear + " " + season : code;
}

function average(value: number | null) {
  return value === null ? "—" : value.toFixed(4);
}

type Data = Awaited<ReturnType<typeof getGradeTrial>>;

function TrialSheet({ data }: { data: Data }) {
  const { begin } = useToast();
  const [draft, setDraft] = useState(data.draft);
  const [term, setTerm] = useStoredValue("bjut:trial:" + data.owner + ":term", z.string(), "");
  const [saving, setSaving] = useState<"idle" | "saving" | "failed">("idle");
  const latest = useRef(0);
  useEffect(() => {
    if (!latest.current) setDraft(data.draft);
  }, [data.draft]);
  const [name, setName] = useState("");
  const [credits, setCredits] = useState("");
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const rows = trialRows(data.courses, draft.plans);
  const current = currentTerm();
  const terms = [...new Set([...rows.map(row => row.termCode), current])].sort().reverse();
  const selected = terms.includes(term) ? term : rows.find(row => row.scoreNumeric === null)?.termCode ?? terms[0]!;
  const visible = rows.filter(row => row.termCode === selected);
  const base = trialTotals(data.courses, {});
  const total = trialTotals(rows, draft.scores);
  const delta = base.average === null || total.average === null ? null : total.average - base.average;
  const invalid = (value: string) => value !== "" && (!/^\d+(\.\d*)?$/.test(value) || Number(value) > 100);
  const badInput = Object.values(inputs).some(invalid);

  async function change(next: TrialDraft) {
    const version = ++latest.current;
    setDraft(next);
    setSaving("saving");
    const finish = begin("trial-save", "正在保存试算");
    try {
      await saveGradeTrial(data.owner, next);
      if (latest.current === version) { setSaving("idle"); finish("试算已保存"); }
    } catch {
      if (latest.current !== version) return;
      setSaving("failed");
      finish({ kind: "error", message: "测试成绩保存失败，请重试" });
    }
  }

  function update(id: string, value: string, original: number | null) {
    setInputs(previous => ({ ...previous, [id]: value }));
    if (invalid(value)) return;
    const scores = { ...draft.scores };
    const score = value === "" ? null : Number(value);
    if (score === original) delete scores[id];
    else scores[id] = score;
    void change({ ...draft, scores });
  }

  function remove(id: string) {
    const scores = { ...draft.scores };
    const rest = { ...inputs };
    delete rest[id];
    delete scores[id];
    setInputs(rest);
    void change({ plans: draft.plans.filter(row => row.id !== id), scores });
  }

  const duplicate = visible.some(row => row.name === name.trim());
  const canAdd = name.trim() && !duplicate && Number(credits) > 0 && Number(credits) <= 100;
  return <>
    <dl className="trial-stats" aria-live="polite">
      <div><dt>实际加权</dt><dd>{average(base.average)}</dd></div>
      <div><dt>测试后加权</dt><dd>{badInput ? "—" : average(total.average)}</dd></div>
      <div><dt>变化</dt><dd className={badInput || !delta ? "" : delta > 0 ? "gain" : "loss"}>
        {badInput || delta === null ? "—" : (delta > 0 ? "+" : "") + delta.toFixed(4)}
      </dd></div>
      <div><dt>计入学分</dt><dd>{badInput ? "—" : Number(total.credits.toFixed(4))}</dd></div>
    </dl>
    <div className="trial-bar">
      <Select aria-label="测试学期" value={selected} options={terms.map(value => ({ value, label: termLabel(value) }))}
        onChange={setTerm} />
      <span role="status">{badInput ? "分数范围为 0–100" : saving === "saving" ? "保存中…" : ""}</span>
      {saving === "failed" && <Button onClick={() => void change(draft)}>重新保存</Button>}
      <Button onClick={() => { setInputs({}); void change({ ...draft, scores: {} }); }}
        disabled={!Object.keys(draft.scores).length && !Object.keys(inputs).length}><RotateCcw size={14} />重置分数</Button>
    </div>
    <div>
      <div className="trial-row trial-label"><span>课程</span><span>学分</span><span>原成绩</span><span>测试分</span></div>
      {visible.map(row => {
        const score = Object.hasOwn(draft.scores, row.id) ? draft.scores[row.id] : row.scoreNumeric;
        const value = inputs[row.id] ?? String(score ?? "");
        return <div key={row.id} className="trial-row">
          <strong>{row.name}</strong><span>{row.credits}</span><span>{row.scoreNumeric ?? "—"}</span>
          <Input inputMode="decimal" aria-label={row.name + "测试分"} placeholder="不计入"
            aria-invalid={invalid(value)} value={value} onChange={event => update(row.id, event.target.value.trim(), row.scoreNumeric)} />
          {row.id.startsWith("plan-") && <Action aria-label={"删除" + row.name} onClick={() => remove(row.id)}><Trash2 size={15} /></Action>}
        </div>;
      })}
      {!visible.length && <p className="courses-empty">本学期暂无课程</p>}
    </div>
    <Form className="trial-add" onSubmit={event => {
      event.preventDefault();
      if (!canAdd) return;
      const plan = { id: "plan-" + crypto.getRandomValues(new Uint32Array(3)).join("-"),
        name: name.trim(), termCode: selected, credits: Number(credits) };
      setTerm(selected);
      void change({ ...draft, plans: [...draft.plans, plan] });
      setName(""); setCredits("");
    }}>
      <Input aria-label="测试课程名称" placeholder="课程名称" maxLength={120} value={name} onChange={e => setName(e.target.value)} />
      <Input aria-label="测试课程学分" placeholder="学分" type="number" step="any" min="0" max="100" value={credits} onChange={e => setCredits(e.target.value)} />
      <Button type="submit" disabled={!canAdd}><Plus size={15} />添加课程</Button>
      {duplicate && <span role="alert">该学期已有同名课程</span>}
    </Form>
  </>;
}

export function GradeTrial({ onClose }: { onClose: () => void }) {
  const { state, reload } = useApiQuery(getGradeTrial, snapshots.trial, "成绩试算");
  return <Panel className="grade-trial">
    <PanelHeading as="div"><h3>测试成绩</h3><Button onClick={onClose}><ArrowLeft size={15} />返回明细</Button></PanelHeading>
    {state.status === "success" ? <TrialSheet key={state.data.owner} data={state.data} />
      : state.status === "error" ? <div role="alert">{state.error.message}<Button onClick={reload}>重试</Button></div>
      : <div className="loading">正在读取课程…</div>}
  </Panel>;
}
