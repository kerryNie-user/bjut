import { ArrowUpRight, BookOpen, CalendarDays, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { weekdays } from "../../domain/agenda";
import { classBands, type Enrollment, type EnrollmentSchedule } from "../../domain/enrollment";
import { snapshots } from "../api";
import { useEnrollment } from "../hooks/useEnrollment";
import { StudyPlan } from "./StudyPlan";
import { Action, Button, Disclosure, DisclosureTitle, IconButton, Panel, PanelHeading, Select } from "./ui";

function Calendar({ timetable, week }: { timetable: EnrollmentSchedule; week: number }) {
  const rows = useMemo(() => classBands(timetable), [timetable]);
  const [selected, select] = useState(() => {
    const row = rows.findIndex(r => r.cells.some(c => c.lessons.length));
    return row < 0 ? 0 : row * 7 + rows[row]!.cells.findIndex(c => c.lessons.length);
  });
  const [focus, setFocus] = useState(selected);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const [plan, setPlan] = useState(false);
  const row = rows[Math.floor(selected / 7)] ?? rows[0]!;
  const day = selected % 7;
  const cell = row.cells[day]!;
  const weeks = Array.from({ length: timetable.weeks }, (_, i) => i + 1);
  const pending = timetable.courses.filter(course => !course.meetings.length);
  const visible = (item: typeof cell) => item.lessons.filter(c => !week || c.weeks.includes(week));
  const emptyWeekend = rows.every(r => r.cells.slice(5).every(c => !visible(c).length));

  function move(event: KeyboardEvent, index: number) {
    const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
    if (!delta) return;
    event.preventDefault();
    const next = index + delta;
    if (Math.abs(delta) === 1 && Math.floor(next / 7) !== Math.floor(index / 7)) return;
    const el = buttons.current[next];
    if (el) { select(next); requestAnimationFrame(() => el.focus()); }
  }

  return <div className="class-map">
    <div className="class-week" role="group" aria-label="每周已选课程时段" data-compact={emptyWeekend || undefined}>
      <div className="class-days">
        <span aria-hidden="true" />
        {weekdays.map((label, j) => <Action key={label} aria-pressed={day === j}
          onClick={() => { select(selected - day + j); setFocus(selected - day + j); }}>{label}</Action>)}
      </div>
      {rows.map(({ period, cells }, i) => <div className="class-period" key={period}>
        <span>{period}</span>
        {cells.map((item, j) => {
          const index = i * 7 + j;
          const courses = visible(item);
          const first = courses[0];
          const title = [weekdays[j] + " 第 " + period + " 节", ...courses.map(c => c.name + "（" + c.label + "）"),
            week ? (first ? "" : "空闲") : "空闲 " + item.free + "/" + timetable.weeks + " 周"].filter(Boolean).join(" · ");
          return <Action key={j} ref={el => { buttons.current[index] = el; }}
            tabIndex={index === focus ? 0 : -1} aria-label={title} data-day={j === day || undefined}
            aria-pressed={selected === index} data-filled={!!first || undefined}
            data-partial={!!first && !week && item.free * 2 >= timetable.weeks || undefined}
            data-regular={!week && !!first && courses.length === 1 && first.weeks.length * 3 >= timetable.weeks * 2 &&
              first.weeks.every((w, i) => w === i + 1) || undefined}
            onFocus={() => setFocus(index)} onKeyDown={e => move(e, index)}
            onClick={() => select(index)}>
            {first ? <>
              <strong>{first.name}</strong>
              {courses.length > 1 ? <span>共 {courses.length} 门</span> : !week && <span>{first.label}</span>}
            </> : <span className="class-gap">空闲</span>}
          </Action>;
        })}
      </div>)}
    </div>
    <aside className="class-side">
      <div className="class-detail" role="status" aria-live="polite">
        <div><CalendarDays size={16} />{weekdays[day]} · 第 {row.period} 节</div>
        {visible(cell).map(c => <div className="class-course" key={c.name}>
          <strong>{c.name}</strong><span>{c.label}</span>
        </div>)}
        {!visible(cell).length && <strong>{week ? "本周空闲" : "全学期空闲"}</strong>}
        <div className="class-weeks">
          {weeks.map(w => <span key={w} aria-current={week === w || undefined}
            data-busy={cell.lessons.some(c => c.weeks.includes(w)) || undefined}>{w}</span>)}
        </div>
        <span>空闲 {cell.free} / {timetable.weeks} 周</span>
      </div>
      {pending.length > 0 && <Disclosure className="class-pending">
        <DisclosureTitle>时间待定 · {pending.length} 门</DisclosureTitle>
        {pending.map((c, i) => <div key={i}>{c.name}</div>)}
      </Disclosure>}
      <Button className="class-plan" onClick={() => setPlan(true)}><BookOpen size={17} />培养方案<ArrowUpRight size={16} /></Button>
    </aside>
    {plan && <StudyPlan close={() => setPlan(false)} />}
  </div>;
}

// 选课窗口关闭时可把同学期的周课表缩为参考。仅在视图中使用，不能替代教务已选记录。
function cachedCalendar(term: string): EnrollmentSchedule | null {
  const snapshot = snapshots.timetable.read(term)?.snapshot ?? snapshots.timetable.read()?.snapshot;
  if (!snapshot || (term && snapshot.term.code !== term)) return null;
  return {
    checkedAt: snapshot.revision.observedAt,
    weeks: snapshot.term.maxWeek,
    periods: Math.max(1, ...snapshot.periods.map(p => p.period), ...snapshot.lessons.map(l => l.endPeriod ?? 0)),
    courses: snapshot.lessons.map(({ name, day, startPeriod, endPeriod, weeks }) => ({
      name,
      meetings: day && startPeriod && endPeriod ? [{ day, first: startPeriod, last: endPeriod, weeks }] : [],
    })),
  };
}

export function EnrollmentTimetable({ data }: { data: Enrollment }) {
  const { busy, error, run } = useEnrollment();
  const timetable = useMemo(() => data.timetable ?? cachedCalendar(data.term), [data.timetable, data.term]);
  const locked = !!busy || !!error;
  const attempted = useRef("");
  const [week, setWeek] = useState(0);
  const current = timetable && week <= timetable.weeks ? week : 0;
  useEffect(() => {
    if (locked || data.timetable || data.notice || !data.checkedAt || !data.term || attempted.current === data.term) return;
    attempted.current = data.term;
    void run({ action: "timetable" });
  }, [locked, data.notice, data.checkedAt, data.term, data.timetable, run]);
  const refreshing = busy === "timetable";
  const title = timetable && !data.timetable ? "课表参考" : "已选课表";
  return <Panel className="enroll-calendar" aria-label={title}>
    <PanelHeading>
      <h3>{title}</h3>
      <div className="enroll-tools">
        {timetable && <Select aria-label="已选周次" value={String(current)}
          onChange={v => setWeek(Number(v))} options={Array.from({ length: timetable.weeks + 1 }, (_, i) =>
            ({ value: String(i), label: i ? "第 " + i + " 周" : "全部周次" }))} />}
        <IconButton aria-label="刷新已选课表" disabled={locked}
          aria-busy={refreshing} onClick={() => void run({ action: "timetable" })}>
          <RefreshCw size={15} className={refreshing ? "enroll-spin" : undefined} />
        </IconButton>
      </div>
    </PanelHeading>
    {timetable ? <Calendar key={timetable.checkedAt} timetable={timetable} week={current} /> :
      <div className="enroll-schedule-empty">{busy ? "正在读取课表…" : "暂无课表"}</div>}
  </Panel>;
}
