import { Action, DataTable, IconButton, Panel, PanelHeading, Select, TableFrame, useToast } from "./ui";
import { Award, ChevronDown, RefreshCw } from "lucide-react";
import { useId, useState } from "react";
import { z } from "zod";

import { rankingThroughTerm, weightedRankings, type RankingHistory } from "../../domain/grade-rankings";
import { describeSemester, sortTermCodesNewestFirst } from "../../domain/semester";
import { termCodeSchema } from "../../domain/timetable";
import { startSync } from "../api";
import { useStoredValue } from "../hooks/useStoredValue";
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
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const { begin } = useToast();
  const [latest] = weightedRankings(history);
  const group = history?.[type];
  const rows = (group?.rows ?? []).map(row => ({
    row, through: rankingThroughTerm(row.termCode),
  }));
  const terms = sortTermCodesNewestFirst([...new Set([...semesters, ...rows.map(item => item.through)])]);
  const selected = terms.includes(filter.through) ? filter.through : "";
  const shown = rows.filter(({ through }) => !selected || through === selected);

  async function refresh() {
    setBusy(true);
    const finish = begin("ranking", "正在查询成绩与排名");
    try {
      const sync = await startSync();
      reload();
      finish(sync.rankingsDenied
        ? { kind: "error", message: "教务暂未授权查询排名" }
        : sync.rankingsIncomplete
        ? { kind: "info", message: "部分排名未能更新，已保留上次记录" }
        : { kind: "success", message: "成绩与排名已同步" });
    } catch (error) {
      finish({ kind: "error", message: error instanceof Error ? error.message : "同步失败" });
    } finally {
      setBusy(false);
    }
  }

  return <Panel className="grade-rankings" aria-label="历年成绩排名统计" aria-busy={busy || loading}>
    <Action className="rank-summary" aria-expanded={expanded} aria-controls={detailsId}
      onClick={() => setExpanded(open => !open)}>
      <span className="rank-title"><Award size={18} aria-hidden="true" />专业排名</span>
      <span>{latest ? <Position rank={latest[1].weighted.majorRank} size={latest[1].majorSize} /> : "—"}</span>
      <ChevronDown size={17} aria-hidden="true" />
    </Action>
    <div id={detailsId} hidden={!expanded} className="rank-details">
      <PanelHeading as="div">
        <h3>历年成绩排名统计{group?.stale && rows.length > 0 && <small className="rank-cache">上次记录</small>}</h3>
        <div className="rank-filters">
          <Select aria-label="排名指标" value={metric} options={options(metrics)}
            onChange={value => setMetric(value as keyof typeof metrics)} />
          <Select aria-label="统计类型" value={type} options={options(types)}
            onChange={value => { setType(value as keyof typeof types); setFilter({ through: "" }); }} />
          <Select aria-label="截至学期" value={selected} options={[
            { value: "", label: "全部学期" }, ...terms.map(value => ({ value, label: semesterLabel(value) })),
          ]} onChange={through => setFilter({ through })} />
        </div>
        <IconButton aria-label="同步成绩与排名" title="同步成绩与排名"
          disabled={busy || loading} onClick={() => void refresh()}>
          <RefreshCw size={16} className={busy ? "spin" : ""} />
        </IconButton>
      </PanelHeading>
      {shown.length ? <TableFrame><DataTable aria-label={metrics[metric] + "排名"}>
        <thead><tr>
          <th scope="col">截至学期</th><th scope="col">{metrics[metric]}</th>
          <th scope="col">专业排名</th><th scope="col">排名百分比</th>
          <th scope="col">班级排名</th><th scope="col">统计日期</th>
        </tr></thead>
        <tbody>{shown.map(({ row, through }, index) => {
          const item = row[metric];
          return <tr key={row.termCode + row.recordedAt + index}>
            <td>{semesterLabel(through)}</td>
            <td data-label={metrics[metric]}>{item.value?.toFixed(2) ?? "—"}</td>
            <td data-label="专业排名"><Position rank={item.majorRank} size={row.majorSize} /></td>
            <td data-label="排名百分比">{item.majorPercent ?? "—"}</td>
            <td data-label="班级排名"><Position rank={item.classRank} size={row.classSize} /></td>
            <td title={row.recordedAt}>{row.recordedAt.slice(0, 10)}</td>
          </tr>;
        })}</tbody>
      </DataTable></TableFrame> : <div className="dashboard-no-data">
        {loading ? "正在读取排名…" : group?.stale ? "排名查询失败" : selected ? "该学期暂无排名" : "暂无排名记录"}
      </div>}
    </div>
  </Panel>;
}
