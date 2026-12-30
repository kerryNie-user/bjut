import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { weekdays } from "../../domain/agenda";
import { shanghaiDate, weekDate } from "../../domain/timetable";
import {
  confirmedFree, countPeriods, weekOf, type Catalog, type Campus, type Query, type Room, type initialView,
} from "../classrooms";
import { directoryData, freeData, roomFreshMs, useClassrooms, weekData } from "../hooks/useClassrooms";
import { Button, ControlLabel, DataTable, IconButton, Panel, PanelHeading, SearchSelect, Select, TableFrame } from "./ui";

type View = ReturnType<typeof initialView>;
type Props = {
  options: Catalog;
  view: View;
  change: (patch: Partial<View>) => void;
  modes: ReactNode;
};
const shortDate = (date: string) => date.slice(5).replace("-", "/");
const byName = new Intl.Collator("zh-CN", { numeric: true });
const todayInTerm = (o: Catalog) => {
  const today = shanghaiDate();
  return today < o.start ? o.start : today > o.end ? o.end : today;
};

function WeekBoard({ options, campus, room, week, lazy, confirmed }: {
  options: Catalog; campus: Campus; room: Room; week: number; lazy: boolean; confirmed: Query | null;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(!lazy);
  useEffect(() => {
    if (!lazy || !box.current) return;
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => setVisible(!!entry?.isIntersecting), { rootMargin: "120px" });
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [lazy]);
  const date = weekDate(options.start, week, 1);
  const days = weekdays.map((name, i) => ({ name, date: weekDate(options.start, week, i + 1) })).filter(d => d.date <= options.end);
  const { data, busy, failed, reload } = useClassrooms(weekData, !lazy || visible ? {
    term: options.term, campus: campus.value, date, room: { id: room.id, name: room.name },
  } : null);
  const today = shanghaiDate();
  const count = countPeriods(campus);
  return <div ref={box}>
    <Panel className="room-board" aria-busy={busy}>
      <PanelHeading>
        <h3>{room.name}</h3>
        <span>第 {week} 周</span>
        {failed && data && <span>上次结果</span>}
        <IconButton aria-label={"刷新第 " + week + " 周占用表"} disabled={busy || (lazy && !visible)} onClick={reload}>
          <RefreshCw size={16} className={busy ? "spin" : ""} />
        </IconButton>
      </PanelHeading>
      <TableFrame>
        <DataTable aria-label={room.name + " 第 " + week + " 周占用表"}>
          <thead><tr><th scope="col">节次</th>
            {days.map(d => <th scope="col" key={d.date} aria-current={today === d.date ? "date" : undefined}>
              {d.name}<small>{shortDate(d.date)}</small>
            </th>)}
          </tr></thead>
          <tbody>{Array.from({ length: count }, (_, i) => <tr key={i}>
            <th scope="row">{i + 1}<small>{campus.periods[i]}</small></th>
            {days.map((d, j) => {
              const bit = 1 << i;
              const available = data?.available[j];
              const knownFree = confirmed && confirmedFree(confirmed, d.date, i + 1);
              const state = (data?.days[j] ?? 0) & bit ? "used"
                : available != null ? (available & bit ? "free" : "unavailable")
                : knownFree ? "free" : !data && !failed ? "pending" : "unknown";
              const label = { used: "占用", unavailable: "不可用", free: "空闲", unknown: "未知", pending: "…" }[state];
              return <td key={d.date} data-state={state} title={state === "unknown" ? "暂时无法确认占用情况"
                : state === "unavailable" ? "教务未列为空闲" : undefined}
                aria-label={d.date + " " + d.name + " 第 " + (i + 1) + " 节 " + label}>{label}</td>;
            })}
          </tr>)}</tbody>
        </DataTable>
      </TableFrame>
      {failed && !data && <Button onClick={reload}>重新查询</Button>}
    </Panel>
  </div>;
}

export function RoomSchedule({ options, view, change, modes }: Props) {
  const campus = options.campuses.find(c => c.value === view.campus)!;
  const date = todayInTerm(options);
  const max = weekOf(options, options.end);
  const weeks = Array.from({ length: max }, (_, i) => i + 1);
  const { data, failed, busy, reload } = useClassrooms(directoryData, { term: options.term, campus: campus.value, date });
  const saved = view.query.campus === campus.value ? freeData.read(JSON.stringify(view.query)) : undefined;
  const directory = new Map(data?.rooms.map(r => [r.id, r]));
  // A room in the time search can be missing from the school's daily directory.
  if (data || failed) {
    for (const r of saved?.data.rooms ?? []) if (!directory.has(r.id)) directory.set(r.id, r);
  }
  const selected = view.selected;
  if (selected && !directory.has(selected.id)) directory.set(selected.id, selected);
  const buildings = [...new Set([...directory.values()].map(r => r.building).filter(Boolean))].sort(byName.compare);
  const building = buildings.includes(view.roomBuilding) ? view.roomBuilding : "";
  const list = [...directory.values()].filter(r => !building || r.building === building)
    .sort((a, b) => byName.compare(a.name, b.name));
  const counts = new Map<string, number>();
  const choices = list.map(({ id, name, seats }, i) => {
    const order = (counts.get(name) ?? 0) + 1;
    counts.set(name, order);
    const label = order > 1 || list[i + 1]?.name === name
      ? name + "（" + order + "）" + (seats == null ? "" : " · " + seats + " 座") : name;
    return { value: id, label };
  });
  const room = list.find(r => r.id === selected?.id) ?? list[0];
  const age = Date.now() - (saved?.at ?? 0);
  const confirmed = saved && age >= 0 && age < roomFreshMs &&
    saved.data.rooms.some(r => r.id === room?.id && r.name === room.name) ? view.query : null;
  const week = view.week;
  return <>
    <Panel className="room-query">
      {modes}
      <div className="room-pick">
        <ControlLabel>
          <span>校区</span>
          <Select aria-label="校区" options={options.campuses} value={campus.value}
            onChange={campus => change({ campus, roomBuilding: "", selected: null })} />
        </ControlLabel>
        <ControlLabel>
          <span>教学楼</span>
          <Select aria-label="教学楼" disabled={!buildings.length} value={building}
            options={[{ value: "", label: "全部教学楼" }, ...buildings.map(label => ({ value: label, label }))]}
            onChange={roomBuilding => change({ roomBuilding, selected: null })} />
        </ControlLabel>
        <ControlLabel>
          <span>教室</span>
          <SearchSelect key={campus.value + ":" + building} aria-label="教室名称" placeholder="输入教室名称" disabled={!list.length}
            options={choices} value={room?.id ?? ""}
            onChange={id => change({ selected: directory.get(id) ?? null })} />
        </ControlLabel>
        <div className="room-week-nav">
          <IconButton aria-label="上一周" disabled={week <= 1} onClick={() => change({week:week - 1})}>
            <ChevronLeft size={16} />
          </IconButton>
          <Select aria-label="查看周次" value={String(week)}
            options={[{ value: "0", label: "全学期" }, ...weeks.map(i => ({ value: String(i), label: "第 " + i + " 周" }))]}
            onChange={v => change({week:+v})} />
          <IconButton aria-label="下一周" disabled={!week || week >= max} onClick={() => change({week:week + 1})}>
            <ChevronRight size={16} />
          </IconButton>
          <Button onClick={() => change({week:weekOf(options,date)})}>本周</Button>
        </div>
      </div>
      {failed && <Button disabled={busy} onClick={reload}>重新加载教室</Button>}
    </Panel>
    {room && (week ? [week] : weeks).map(n =>
      <WeekBoard key={campus.value + ":" + room.id + ":" + n + ":" + !week}
        options={options} campus={campus} room={room} week={n} lazy={!week} confirmed={confirmed} />)}
  </>;
}
