import { LoaderCircle, Search } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { weekdays } from "../../domain/agenda";
import { categories, type CourseFilter, type Enrollment, type Section } from "../../domain/enrollment";
import { Action, Button, Checkbox, ControlLabel, DataTable, ErrorState, Form, Input,
  PageLink, Panel, PanelHeading, SegmentedControl, Select, TableFrame } from "../components/ui";
import { useEnrollment } from "../hooks/useEnrollment";
import { EnrollmentTimetable } from "../components/EnrollmentTimetable";
import { usePageLoading } from "../hooks/usePageLoading";
import "../enrollment.css";

const days = ["不限星期", ...weekdays].map((label, index) => ({ value: String(index), label }));
const initial: CourseFilter = { category: "major", keyword: "", day: 0 };

function stamp(value: string) {
  return new Date(value).toLocaleTimeString("zh-CN", {
    timeZone: "Asia/Shanghai", hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
}
function classLabel(row: Section) {
  return row.className.split("-").at(-1) + " 班";
}
function when(row: Section) {
  return row.schedule.replace(/(?:星期|周)([一二三四五六日天])第([\d-]+)节\{([^}]+)\}/g, "周$1 $2 节 · $3")
    .replace(/(\d)-(?=\d)/g, "$1–") || "时间待定";
}

function Result({ row }: { row: Section }) {
  if (row.chosen) return <span className="enroll-result already">已选</span>;
  if (row.restriction || row.conflict) return <span className="enroll-result blocked">{row.restriction || row.conflict}</span>;
  if (row.capped && row.count >= row.capacity) return <span className="enroll-result full">已满</span>;
  return <span className="enroll-result ready">无冲突</span>;
}

function Loading() {
  const { progress } = useEnrollment();
  return <div className="enroll-loader" role="status">
    <LoaderCircle size={16} className="enroll-spin" aria-hidden="true" />
    {progress?.message || "加载中"}
    {progress && progress.total > 0 && <span>{progress.completed}/{progress.total}</span>}
  </div>;
}

function LoadMore({ revision, paused }: { revision: string; paused: boolean }) {
  const { run, busy } = useEnrollment();
  const end = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const running = useRef(false);
  const load = useCallback(async () => {
    if (paused || running.current) return;
    running.current = true;
    const ok = await run({ action: "more", revision });
    setFailed(!ok);
    running.current = false;
  }, [paused, revision, run]);
  useEffect(() => {
    const node = end.current;
    if (!node || paused || failed) return;
    // The desktop view scrolls in its own layer, phones scroll the document.
    // Require a downward scroll for each batch. Filtering to an empty list
    // must not drain the entire catalog while the button stays visible.
    const layer = node.closest(".view-layer");
    const offset = () => window.scrollY + (layer?.scrollTop ?? 0);
    let previous = offset();
    const scroll = (event: Event) => {
      if (event.target !== document && event.target !== layer) return;
      const y = offset();
      const down = y > previous;
      previous = y;
      if (!down) return;
      const bottom = event.target === layer && layer ? layer.getBoundingClientRect().bottom : window.innerHeight;
      if (node.getBoundingClientRect().top <= bottom + 240) void load();
    };
    window.addEventListener("scroll", scroll, { capture: true, passive: true });
    return () => window.removeEventListener("scroll", scroll, true);
  }, [paused, failed, load]);
  return <div className="enroll-more" ref={end}>
    {busy === "more" ? <Loading /> :
      <Action onClick={() => void load()} disabled={paused}>{failed ? "重新加载" : "加载更多"}</Action>}
  </div>;
}

function Catalog({ data }: { data: Enrollment }) {
  const { run, busy, error } = useEnrollment();
  const [filter, setFilter] = useState<CourseFilter>(data.search?.filter ?? initial);
  const [free, setFree] = useState(false);
  const locked = !!busy || !!error;
  const results = data.search;
  const reconnecting = useRef(false);
  useEffect(() => {
    if (reconnecting.current && !data.reading && results) setFilter(results.filter);
    reconnecting.current = !!data.reading;
  }, [data.reading, results]);
  const query = (f: CourseFilter) => void run({ action: "search", filter: f });
  const rows = results?.rows.filter(row => !free || (!row.conflict && !row.restriction && !row.chosen));
  const matches = results && results.filter.day === filter.day && results.filter.category === filter.category
    && results.filter.keyword === filter.keyword.trim();
  return <Panel className="enroll-catalog" aria-label="查询教学班">
    <PanelHeading>
      <h3>查询教学班</h3>
      {results && <ControlLabel className="enroll-free">
        <Checkbox checked={free} onChange={e => setFree(e.target.checked)} />仅看未选且无冲突
      </ControlLabel>}
    </PanelHeading>
    <Form className="enroll-filters" onSubmit={e => {
      e.preventDefault();
      if (!locked) query({ ...filter, keyword: filter.keyword.trim() });
    }}>
      <SegmentedControl className="enroll-tabs" aria-label="课程类别">
        {(Object.keys(categories) as CourseFilter["category"][]).map(category =>
          <Action key={category} aria-pressed={filter.category === category} disabled={locked}
            onClick={() => setFilter({ ...filter, category })}>{categories[category]}</Action>)}
      </SegmentedControl>
      <Select aria-label="上课星期" value={String(filter.day)} options={days} disabled={locked}
        onChange={v => setFilter({ ...filter, day: Number(v) })} />
      <Input type="search" aria-label="课程名称或课程号" placeholder="课程名称或课程号" maxLength={80}
        disabled={locked} value={filter.keyword} onChange={e => setFilter({ ...filter, keyword: e.target.value })} />
      <Button type="submit" variant="primary" disabled={locked}>
        {busy === "search" ? <LoaderCircle size={15} className="enroll-spin" aria-hidden="true" />
          : <Search size={15} />}{busy === "search" ? "查询中" : "查询"}
      </Button>
    </Form>
    {(busy === "search" || busy === "read") && <Loading />}
    {data.notice && <div className="enroll-notice">{data.notice}{results && " · 上次查询"}</div>}
    {results && <>
      <div className="enroll-search-meta">
        <span>{categories[results.filter.category]} · {days[results.filter.day]?.label}
          {results.filter.keyword && " · " + results.filter.keyword} · {rows?.length} 个班</span>
        <span title={new Date(results.checkedAt).toLocaleString("zh-CN", {timeZone:"Asia/Shanghai"})}>{stamp(results.checkedAt)}</span>
      </div>
      {!!rows?.length ? <TableFrame className="enroll-table">
        <DataTable aria-label="教学班查询结果">
          <thead><tr><th>课程 / 教学班</th><th>上课时间 / 教室</th><th>已报 / 容量</th><th>核对结果</th></tr></thead>
          <tbody>{rows.map(row => (
            <tr key={row.id}>
              <td><strong>{row.name}</strong><small>{row.code} · {classLabel(row)} · {Number(row.credits)} 学分</small>
                <small>{row.teacher || "教师待定"}{row.campus && " · " + row.campus}</small>
                {row.note && <small className="enroll-note">{row.note}</small>}
              </td>
              <td><div className="enroll-schedule">{when(row)}</div>
                <small>{[...new Set(row.room.split("\n"))].join("、")}</small></td>
              <td className="enroll-count">{row.count} / {row.capacity}
                {row.capped && <small>余 {Math.max(0, row.capacity - row.count)}</small>}</td>
              <td><Result row={row} /></td>
            </tr>
          ))}</tbody>
        </DataTable>
      </TableFrame> : <div className="enroll-empty">{results.more ? "已加载的教学班中暂无匹配结果" : "暂无符合条件的教学班"}</div>}
      {results.more && matches && !data.notice &&
        <LoadMore key={data.revision} revision={data.revision} paused={locked} />}
    </>}
  </Panel>;
}

export function EnrollmentPage() {
  const { data, error, refresh } = useEnrollment();
  usePageLoading(!data && !error);
  return <section className="enrollment-page" aria-label="自主选课">
    {error && <ErrorState>
      <div><strong>无法读取选课信息</strong><p>{error}</p>
        <Button onClick={() => void refresh()}>重新加载</Button>
        <PageLink href="/settings">教务账号设置</PageLink>
      </div>
    </ErrorState>}
    {data ? <><EnrollmentTimetable data={data} /><Catalog data={data} /></>
      : !error && <Panel className="loading"><Loading /></Panel>}
  </section>;
}
