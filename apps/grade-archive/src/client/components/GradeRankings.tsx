import { Award, ChevronDown, RefreshCw } from "lucide-react";
import { useState } from "react";
import { z } from "zod";

import { rankingThroughTerm, weightedRankings, type RankingHistory } from "../../domain/grade-rankings";
import { describeSemester, sortTermCodesNewestFirst } from "../../domain/semester";
import { termCodeSchema } from "../../domain/timetable";
import { startSync } from "../api";
import { useStoredValue } from "../hooks/useStoredValue";
import { useToast } from "./ToastProvider";
import { Select } from "./ui/Select";
import "./grade-rankings.css";

const metrics = {
  weighted: "加权成绩", average: "平均成绩",
  weightedGpa: "加权绩点", averageGpa: "平均绩点",
};
const types = { preview: "临时查看", result: "结果查询" };
// 旧版保存的是教务统计学期，升级后仍选中同一条排名。
const termFilter = z.union([
  z.object({ through: z.string() }),
  termCodeSchema.transform(code => ({ through: rankingThroughTerm(code) })),
]);
const options = (labels: Record<string, string>) =>
  Object.entries(labels).map(([value, label]) => ({ value, label }));

function semesterLabel(code: string) {
  const { academicYear, season } = describeSemester(code, code);
  return season ? `${academicYear} ${season}` : academicYear;
}

function Position({ rank, size }: { rank: number | null; size: number | null }) {
  if (rank === null) return <>—</>;
  return <><b>{rank}</b>{size !== null && <small> / {size}</small>}</>;
}

function Change({ current, previous }: { current: number | null; previous: number | null | undefined }) {
  if (current == null || previous == null) return <>—</>;
  const delta = previous - current;
  if (!delta) return <>持平</>;
  return <span className={delta > 0 ? "rank-rise" : "rank-fall"}>{delta > 0 ? "上升" : "下降"} {Math.abs(delta)} 名</span>;
}

interface Props {
  history: RankingHistory | null | undefined;
  semesters: string[];
  loading: boolean;
  reload: () => void;
}

export function GradeRankings({ history, semesters, loading, reload }: Props) {
  const [metric, setMetric] = useStoredValue("bjut:rank:metric", z.enum(["weighted", "average", "weightedGpa", "averageGpa"]), "weighted");
  const [type, setType] = useStoredValue("bjut:rank:type", z.enum(["preview", "result"]), "preview");
  const [filter, setFilter] = useStoredValue("bjut:rank:term", termFilter, { through: "" });
  const [busy, setBusy] = useState(false);
  const { notify } = useToast();
  const [latest, prior] = weightedRankings(history);
  const group = history?.[type];
  const rows = (group?.rows ?? []).map((row, index, all) => ({
    row, previous: all[index + 1], through: rankingThroughTerm(row.termCode),
  }));
  const terms = sortTermCodesNewestFirst([...new Set([...semesters, ...rows.map(item => item.through)])]);
  const selected = terms.includes(filter.through) ? filter.through : "";
  const shown = rows.filter(({ through }) => !selected || through === selected);

  async function refresh() {
    setBusy(true);
    try {
      const sync = await startSync();
      reload();
      notify(sync.rankingsIncomplete
        ? { kind: "info", message: "部分排名未能更新，已保留上次记录" }
        : { kind: "success", message: "成绩与排名已同步" });
    } catch (error) {
      notify({ kind: "error", message: error instanceof Error ? error.message : "同步失败" });
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel grade-rankings" aria-label="历年成绩排名统计" aria-busy={busy || loading}>
    <details>
    <summary className="rank-summary">
      <span className="rank-title"><Award size={18} aria-hidden="true" />专业排名</span>
      <span className="rank-position">{latest ? <Position rank={latest[1].weighted.majorRank} size={latest[1].majorSize} /> : "—"}</span>
      <span className="rank-change">{latest && prior && <Change current={latest[1].weighted.majorRank} previous={prior[1].weighted.majorRank} />}</span>
      <span className="rank-through">{latest ? "截至 " + semesterLabel(latest[0]) : loading ? "正在读取排名…" : "暂无排名记录"}</span>
      <span className="rank-weighted">累计加权 <b>{latest?.[1].weighted.value?.toFixed(2) ?? "—"}</b></span>
      <span className="rank-open">历史明细<ChevronDown size={15} aria-hidden="true" /></span>
    </summary>
    <div className="panel-heading">
      <h3>历年成绩排名统计</h3>
      <div className="rank-filters">
        <Select aria-label="排名指标" value={metric} options={options(metrics)}
          onChange={value => setMetric(value as keyof typeof metrics)} />
        <Select aria-label="统计类型" value={type} options={options(types)}
          onChange={value => { setType(value as keyof typeof types); setFilter({ through: "" }); }} />
        <Select aria-label="截至学期" value={selected} options={[
          { value: "", label: "全部学期" }, ...terms.map(value => ({ value, label: semesterLabel(value) })),
        ]} onChange={through => setFilter({ through })} />
      </div>
      <button type="button" className="icon-button" aria-label="同步成绩与排名" title="同步成绩与排名"
        disabled={busy || loading} onClick={() => void refresh()}>
        <RefreshCw size={16} className={busy ? "spin" : ""} />
      </button>
    </div>
    {group?.stale && rows.length > 0 && <p className="rank-cache">显示上次同步的排名</p>}
    {shown.length ? <div className="table-wrap"><table aria-label={metrics[metric] + "排名"}>
      <thead><tr>
        <th scope="col">截至学期</th><th scope="col">{metrics[metric]}</th>
        <th scope="col">专业排名</th><th scope="col">较上次</th><th scope="col">排名百分比</th>
        <th scope="col">班级排名</th><th scope="col">统计日期</th>
      </tr></thead>
      <tbody>{shown.map(({ row, previous, through }, index) => {
        const item = row[metric];
        return <tr key={row.termCode + row.recordedAt + index}>
          <td>{semesterLabel(through)}</td>
          <td data-label={metrics[metric]}>{item.value?.toFixed(2) ?? "—"}</td>
          <td data-label="专业排名"><Position rank={item.majorRank} size={row.majorSize} /></td>
          <td data-label="较上次"><Change current={item.majorRank} previous={previous?.[metric].majorRank} /></td>
          <td data-label="排名百分比">{item.majorPercent ?? "—"}</td>
          <td data-label="班级排名"><Position rank={item.classRank} size={row.classSize} /></td>
          <td title={row.recordedAt}>{row.recordedAt.slice(0, 10)}</td>
        </tr>;
      })}</tbody>
    </table></div> : <div className="dashboard-no-data">
      {loading ? "正在读取排名…" : group?.stale ? "排名查询失败" : selected ? "该学期暂无排名" : "暂无排名记录"}
    </div>}
    </details>
  </section>;
}
