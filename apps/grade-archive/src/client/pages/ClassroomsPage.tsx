import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { CalendarRange, ChevronRight, DoorOpen, RefreshCw, Search, UsersRound } from "lucide-react";
import { dayLabel, weekdays } from "../../domain/agenda";
import { weekDate } from "../../domain/timetable";
import { countPeriods, initialView, viewCache, weekOf, type Catalog, type Query, type Room } from "../classrooms";
import {
  Action, Button, ControlLabel, Form, IconButton, Input, Panel, PanelHeading, SegmentedControl, Select,
} from "../components/ui";
import { freeData, optionsData, useClassrooms } from "../hooks/useClassrooms";
import { usePageLoading } from "../hooks/usePageLoading";
import { academicGeneration } from "../page-cache";
import { RoomSchedule } from "../components/RoomSchedule";
import "../classrooms.css";

const all = (label: string) => ({ label, value: "" });

function Filters({ options, filter, set, search, busy }: {
  options: Catalog; filter: Query; set: (q: Query) => void; search: () => void; busy: boolean;
}) {
  const now = new Date();
  const dates = Array.from({ length: 1 + (Date.parse(options.end) - Date.parse(options.start)) / 86400000 }, (_, i) => {
    const value = weekDate(options.start, 1, i + 1);
    return { value, label: dayLabel(value, now) + " · " + weekdays[i % 7] };
  });
  const campus = options.campuses.find(c => c.value === filter.campus) ?? options.campuses[0]!;
  const periods = Array.from({ length: countPeriods(campus) }, (_, i) => ({
    value: String(i + 1), label: "第 " + (i + 1) + " 节",
  }));
  const change = (part: Partial<Query>) => {
    const next = { ...filter, ...part };
    if (next.date > next.endDate) next.endDate = next.date;
    if (next.date === next.endDate) next.last = Math.max(next.first, next.last);
    set(next);
  };
  const switchCampus = (value: string) => {
    const n = countPeriods(options.campuses.find(c => c.value === value)!);
    change({ campus: value, building: "", first: Math.min(filter.first, n), last: Math.min(filter.last, n) });
  };
  return <Form className="room-fields" onSubmit={e => { e.preventDefault(); search(); }}>
    <div className="room-pair" role="group" aria-label="开始时间">
      <ControlLabel>
        <span>开始日期</span>
        <Select aria-label="开始日期" options={dates} value={filter.date}
          onChange={date => change({ date, ...(filter.date === filter.endDate ? { endDate: date } : {}) })} />
      </ControlLabel>
      <ControlLabel>
        <span>开始节次</span>
        <Select aria-label="开始节次" value={String(filter.first)} options={periods}
          onChange={v => change({ first: +v })} />
      </ControlLabel>
    </div>
    <div className="room-pair" role="group" aria-label="结束时间">
      <ControlLabel>
        <span>结束日期</span>
        <Select aria-label="结束日期" options={dates.filter(d => d.value >= filter.date)} value={filter.endDate}
          onChange={endDate => change({ endDate })} />
      </ControlLabel>
      <ControlLabel>
        <span>结束节次</span>
        <Select aria-label="结束节次" value={String(filter.last)}
          options={filter.date === filter.endDate ? periods.slice(filter.first - 1) : periods}
          onChange={v => change({ last: +v })} />
      </ControlLabel>
    </div>
    <div className="room-pair room-location" role="group" aria-label="教室位置">
      <ControlLabel>
        <span>校区</span>
        <Select aria-label="校区" options={options.campuses} value={filter.campus} onChange={switchCampus} />
      </ControlLabel>
      <ControlLabel>
        <span>教学楼</span>
        <Select aria-label="教学楼" options={[all("全部教学楼"), ...campus.buildings]} value={filter.building}
          onChange={building => change({ building })} />
      </ControlLabel>
    </div>
    <div className="room-locations">
      <ControlLabel>
        <span>教室类型</span>
        <Select aria-label="教室类型" options={[all("全部类型"), ...options.types]} value={filter.kind}
          onChange={kind => change({ kind })} />
      </ControlLabel>
      <Button variant="primary" type="submit" disabled={busy}>
        {busy ? <RefreshCw size={16} className="spin" /> : <Search size={16} />}查询
      </Button>
    </div>
  </Form>;
}

function FreeRooms({ options, query, result, search, setSearch, open }: {
  options: Catalog; query: Query; result: ReturnType<typeof useClassrooms<{ rooms: Room[] }>>;
  search: string; setSearch: (s: string) => void; open: (r: Room) => void;
}) {
  const { data, busy, failed, reload } = result;
  const groups = new Map<string, Room[]>();
  const keyword = search.trim().toLowerCase();
  let count = 0;
  for (const room of data?.rooms ?? []) {
    if (keyword && ![room.name, room.building, room.kind].some(value => value.toLowerCase().includes(keyword))) continue;
    const key = room.building || "其他";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(room);
    count++;
  }
  const campus = options.campuses.find(c => c.value === query.campus);
  const start = campus?.periods[query.first - 1]?.slice(0, 5);
  const end = campus?.periods[query.last - 1]?.slice(-5);
  const now = new Date();
  const when = (d: string) => dayLabel(d, now) + " " + weekdays[(new Date(d).getUTCDay() + 6) % 7];
  const same = query.date === query.endDate;
  const summary = same
    ? when(query.date) + " · " + (query.first === query.last ? query.first : query.first + "–" + query.last) + " 节"
    : when(query.date) + " 第 " + query.first + " 节 至 " + when(query.endDate) + " 第 " + query.last + " 节";
  return <Panel aria-busy={busy} className="room-results">
    <PanelHeading>
      <h3>{campus?.label} · {summary}</h3>
      {same && start && end && <span>{start}–{end}</span>}
      {data && <span>{count} 间{failed && " · 上次结果"}</span>}
      <Input type="search" aria-label="筛选教室" placeholder="筛选教室" value={search}
        onChange={e => setSearch(e.target.value)} />
      <IconButton aria-label="刷新空教室" disabled={busy} onClick={reload}>
        <RefreshCw size={16} className={busy ? "spin" : ""} />
      </IconButton>
    </PanelHeading>
    {failed && !data && <Button onClick={reload}>重新查询</Button>}
    {data && !count && <p>{keyword ? "没有匹配的教室" : "这个时段暂无空教室"}</p>}
    {Array.from(groups, ([building, list]) => <section key={building} className="room-group">
      <h4>{building}</h4>
      <ul>{list.map(room => <li key={room.id}>
        <Action aria-label={"查看" + room.name + "占用表"} onClick={() => open(room)}>
          <strong>{room.name}</strong>
          {room.seats !== null && <span><UsersRound size={13} aria-hidden="true" />{room.seats} 座</span>}
          {!query.kind && <small>{room.kind}</small>}
          <ChevronRight size={15} aria-hidden="true" />
        </Action>
      </li>)}</ul>
    </section>)}
  </Panel>;
}

function RoomSearch({ options }: { options: Catalog }) {
  const root = useRef<HTMLDivElement>(null);
  const [view, setView] = useState(() => initialView(options));
  const { byRoom, query } = view;
  const [filter, setFilter] = useState(query);
  const [search, setSearch] = useState("");
  const result = useClassrooms(freeData, byRoom ? null : query);
  useEffect(() => viewCache.write(view), [view]);
  useLayoutEffect(() => {
    const layer = root.current?.closest(".view-layer");
    if (layer) layer.scrollTop = 0;
  }, [byRoom]);
  const open = (room: Room) => {
    setView({ ...view, byRoom: true, selected: room, campus: query.campus,
      roomBuilding: query.building ? room.building : "", week: weekOf(options, query.date) });
  };
  const modes = <SegmentedControl aria-label="查询方式">
        <Action aria-pressed={!byRoom} onClick={() => setView({ ...view, byRoom: false })}>
          <CalendarRange size={16} />按时段
        </Action>
        <Action aria-pressed={byRoom} onClick={() => setView({ ...view, byRoom: true })}>
          <DoorOpen size={16} />按教室
        </Action>
      </SegmentedControl>;
  return <div className="rooms-page" ref={root}>
    {byRoom ? <RoomSchedule options={options} modes={modes} view={view} change={patch => setView({ ...view, ...patch })} /> : <>
    <Panel className="room-query">
      {modes}
      <Filters options={options} filter={filter} set={setFilter} busy={result.busy}
        search={() => {
          setSearch("");
          setView({ ...view, query: filter, campus: filter.campus, selected: null,
            roomBuilding: options.campuses.find(c => c.value === filter.campus)?.buildings
              .find(b => b.value === filter.building)?.label ?? "", week: weekOf(options, filter.date) });
          result.reload();
        }} />
    </Panel>
    <FreeRooms options={options} query={query} result={result} search={search} setSearch={setSearch} open={open} />
    </>}
  </div>;
}

function CatalogView() {
  const { data, failed, reload } = useClassrooms(optionsData, {});
  usePageLoading(!data && !failed);
  if (data) return <RoomSearch key={JSON.stringify(data)} options={data} />;
  return <Panel className="rooms-placeholder">
    {failed && <Button onClick={reload}>重新加载教室</Button>}
  </Panel>;
}

function watchAccount(check: () => void) {
  window.addEventListener("storage", check);
  window.addEventListener("bjut:account-changed", check);
  return () => {
    window.removeEventListener("storage", check);
    window.removeEventListener("bjut:account-changed", check);
  };
}

export default function ClassroomsPage() {
  const account = useSyncExternalStore(watchAccount, academicGeneration);
  return <CatalogView key={account} />;
}
