import { Anchor, PageLink, Panel, PanelHeading } from "./ui";
import { shanghaiDate } from "../../domain/timetable";
import { ArrowRight, CalendarDays, ClipboardList } from "lucide-react";
import type { ReactNode } from "react";
import { activeExams, clockLabel, dayLabel, periodRange } from "../../domain/agenda";
import { useClassAgenda, useExamPreview, useSchedulePreview } from "../hooks/useAgenda";
import { useClock } from "../hooks/useCachedResource";
import { homeTitles } from "../hooks/useHomeLayout";
import { examHref } from "../agenda-links";

export function TodaySchedule() {
  const data = useSchedulePreview("timetable");
  const now = useClock();
  const { today: lessons, hasCalendar, next } = useClassAgenda(data, now);
  const rows = lessons.map(({ lesson, ongoing, start, end, termCode }, i) => {
    const finished = end != null && end <= now.valueOf();
    const isNext =
      !finished &&
      !ongoing &&
      next?.termCode === termCode &&
      next.lesson.key === lesson.key &&
      next.date === shanghaiDate(now);
    const when =
      start != null && end != null ? clockLabel(start) + "–" + clockLabel(end) : periodRange(lesson) + " 节";
    return (
      <PageLink
        key={i}
        href={"/timetable?term=" + termCode}
        className={ongoing ? "ongoing" : finished ? "past" : isNext ? "next-lesson" : ""}
      >
        <time>{when}</time>
        <strong>{lesson.name}</strong>
        <span>
          {[ongoing ? "上课中" : isNext ? "下一节" : "", lesson.location || "教室待定"]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </PageLink>
    );
  });
  if (next && next.date !== shanghaiDate(now))
    rows.push(
      <PageLink key="next" href={"/timetable?term=" + next.termCode} className="next-lesson">
        <time>
          {dayLabel(next.date, now)}{" "}
          {next.start !== null ? clockLabel(next.start) : periodRange(next.lesson) + " 节"}
        </time>
        <strong>下一节 · {next.lesson.name}</strong>
        <span>{next.lesson.location || "教室待定"}</span>
      </PageLink>,
    );
  return <AgendaPanel kind="today" rows={rows} empty={hasCalendar ? "今天没有课程" : "暂无当天课表"} />;
}
export function UpcomingTests() {
  const now = useClock();
  const events = activeExams(useExamPreview(), now);
  const next = events.filter((event) => event.date !== null);
  const rows = next.slice(0, 3).map((item) => {
    const content = (
      <>
        <time>
          {dayLabel(item.date!, now)} {item.start != null ? clockLabel(item.start) : ""}
        </time>
        <strong>{item.title}</strong>
        <span>{item.source === "教务" ? item.exam.location || "考场待定" : "学习通"}</span>
      </>
    );
    return item.source === "教务" ? (
      <PageLink key={item.key} href={examHref(item)}>
        {content}
      </PageLink>
    ) : (
      <Anchor key={item.key} href={examHref(item)} target="_blank" rel="noreferrer">
        {content}
      </Anchor>
    );
  });
  const undated = events.some((event) => !event.date);
  return <AgendaPanel kind="exams" rows={rows} empty={undated ? "有考试时间待定" : "暂无近期考试"} />;
}

function AgendaPanel({ kind, rows, empty }: { kind: "today" | "exams"; rows: ReactNode[]; empty: string }) {
  const Icon = kind === "today" ? CalendarDays : ClipboardList;
  return (
    <Panel aria-label={homeTitles[kind]} className="home-agenda">
      <PanelHeading as="div">
        <h3>
          <Icon size={18} />
          {homeTitles[kind]}
        </h3>
        <PageLink href={kind === "today" ? "/timetable" : "/exams"} className="dashboard-link">
          {kind === "today" ? "查看课表" : "全部考试"}
          <ArrowRight size={14} />
        </PageLink>
      </PanelHeading>
      <div className="home-appointments">{rows.length ? rows : <p>{empty}</p>}</div>
    </Panel>
  );
}
