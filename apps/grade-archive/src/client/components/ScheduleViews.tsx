import { CalendarDays, ClipboardList, ListPlus } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { termCodeSchema } from "../../domain/timetable";
import { Action, SegmentedControl } from "./ui";
import "../schedule.css";

const views = [
  { path: "/timetable", label: "周课表", icon: CalendarDays },
  { path: "/enrollment", label: "选课", icon: ListPlus },
  { path: "/exams", label: "考试安排", icon: ClipboardList },
] as const;

export function isSchedule(path: string) {
  return views.some(view => view.path === path);
}

export function ScheduleViews({ current }: { current: string }) {
  const navigate = useNavigate();
  function open(path: string) {
    if (current === path) return;
    const term = termCodeSchema.safeParse(new URLSearchParams(window.location.search).get("term")).data;
    navigate(path + (term ? "?term=" + term : ""));
  }
  return <SegmentedControl className="schedule-views" aria-label="课表视图">
    {views.map(({ path, label, icon: Icon }) => (
      <Action key={path} aria-pressed={current === path} onClick={() => open(path)}>
        <Icon size={16} aria-hidden="true" />{label}
      </Action>
    ))}
  </SegmentedControl>;
}
