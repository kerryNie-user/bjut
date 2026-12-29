import { RefreshCw } from "lucide-react";
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { weekdays } from "../../domain/agenda";
import { courseAvailability, type Enrollment, type EnrollmentSchedule } from "../../domain/enrollment";
import { useEnrollment } from "../hooks/useEnrollment";
import { Action, IconButton, Panel, PanelHeading } from "./ui";

function Grid({ timetable }: { timetable: EnrollmentSchedule }) {
  const cells = useMemo(() => courseAvailability(timetable), [timetable]);
  const [selected, setSelected] = useState<number | null>(null);
  const [focus, setFocus] = useState(0);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const describe = (index: number) => {
    const row = Math.floor(index / 7);
    const column = index % 7;
    const cell = cells[row]![column]!;
    return [weekdays[column] + " 第 " + (row + 1) + " 节", ...cell.names,
      "空闲 " + cell.free + "/" + timetable.weeks + " 周"].join(" · ");
  };
  function move(event: KeyboardEvent, index: number) {
    if (event.key === "Escape") { setSelected(null); return; }
    const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
    if (!delta) return;
    event.preventDefault();
    const next = index + delta;
    if (Math.abs(delta) === 1 && Math.floor(next / 7) !== Math.floor(index / 7)) return;
    buttons.current[next]?.focus();
  }

  return <>
    <div className="availability-grid" role="group" aria-label="每周已选课程时段">
      <span aria-hidden="true" />
      {weekdays.map(day => <span key={day}>{day}</span>)}
      {cells.map((row, i) => <div className="availability-row" key={i}>
        <span>{i + 1}</span>
        {row.map((cell, j) => {
          const index = i * 7 + j;
          const title = describe(index);
          return <Action key={j} ref={el => { buttons.current[index] = el; }} data-tone={cell.tone}
            tabIndex={index === focus ? 0 : -1} aria-label={title} data-tip={title}
            aria-pressed={selected === index}
            onFocus={() => setFocus(index)}
            onKeyDown={e => move(e, index)}
            onClick={() => setSelected(index === selected ? null : index)} />;
        })}
      </div>)}
    </div>
    <div className="availability-footer">
      <div className="availability-key">
        <span data-tone="free">全空闲</span>
        <span data-tone="partial">空闲 ≥ 一半</span>
        <span data-tone="busy">空闲 &lt; 一半</span>
      </div>
      {selected !== null && selected < cells.length * 7 &&
        <span className="availability-detail" role="status">{describe(selected)}</span>}
    </div>
  </>;
}

export function EnrollmentTimetable({ data }: { data: Enrollment }) {
  const { busy, error, run } = useEnrollment();
  const timetable = data.timetable;
  const locked = !!busy || !!error;
  const refreshing = busy === "timetable";
  return <Panel className="enroll-calendar" aria-label="已选课表">
    <PanelHeading>
      <h3>已选课表</h3>
      <IconButton aria-label="刷新已选课表" title="刷新已选课表" disabled={locked}
        aria-busy={refreshing} onClick={() => void run({ action: "timetable" })}>
        <RefreshCw size={15} className={refreshing ? "enroll-spin" : undefined} />
      </IconButton>
    </PanelHeading>
    {timetable ? <Grid timetable={timetable} /> :
      <div className="enroll-schedule-empty">{busy ? "正在读取课表…" : "查课或刷新后显示"}</div>}
  </Panel>;
}
