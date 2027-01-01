import { ArrowRight, CalendarDays, ClipboardList } from "lucide-react";
import { activeExams, clockLabel, dayLabel, homeExams, periodRange, type Appointment } from "../../domain/agenda";
import { shanghaiDate } from "../../domain/timetable";
import { useClassAgenda, useExamPreview } from "../hooks/useAgenda";
import { useExamMarks } from "../hooks/useExamMarks";
import { useClock } from "../hooks/useCachedResource";
import { ExamLink } from "./ExamLink";
import { PageLink, Panel, PanelHeading } from "./ui";

function ClassLink({ item, next, now }: { item: Appointment; next: boolean; now: Date }) {
  const { date, lesson, ongoing, start, end } = item;
  const finished = end != null && end <= now.valueOf();
  const when = start != null && end != null ? clockLabel(start) + "–" + clockLabel(end) : periodRange(lesson) + " 节";
  return (
    <PageLink
      href={"/timetable?term=" + item.termCode}
      className={ongoing ? "ongoing" : finished ? "past" : next ? "next-lesson" : ""}
    >
      <time>{date !== shanghaiDate(now) && dayLabel(date, now) + " "}<b>{when}</b></time>
      <strong>{lesson.name}</strong>
      <span>{[ongoing ? "上课中" : next ? "下一节" : "", lesson.location || "教室待定"].filter(Boolean).join(" · ")}</span>
    </PageLink>
  );
}

export function HomeAgenda({ courses, exams }: { courses: boolean; exams: boolean }) {
  const now = useClock();
  const date = shanghaiDate(now);
  const { today, next, term, hasLessons } = useClassAgenda(courses, now);
  const active = activeExams(useExamPreview(exams, term), now);
  const [marks] = useExamMarks(active.find(event => event.source === "教务")?.termCode);
  const events = homeExams(active, marks);
  const showClasses = courses && (hasLessons || !exams);
  const rows = today.map(item => ({
    start: item.start,
    content: <ClassLink key={item.lesson.key} item={item} now={now}
      next={next?.date === date && next.lesson.key === item.lesson.key} />,
  }));
  const upcoming = [];
  for (const event of events) {
    if (event.date === date && showClasses) {
      rows.push({ start: event.start, content: <ExamLink key={event.key} event={event} day="考试" className="home-exam" /> });
    } else {
      upcoming.push(event);
    }
  }
  rows.sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity));
  const later = next && next.date !== date ? next : null;
  const timetable = term ? "/timetable?term=" + term : "/timetable";
  const fullExams = term ? "/exams?term=" + term : "/exams";
  return (
    <aside className="home-rail">
      <Panel className="home-agenda" aria-label={showClasses ? "今日安排" : "考试安排"}>
        {showClasses && <>
          <PanelHeading>
            <h3><CalendarDays size={18} />今日安排</h3>
            <PageLink href={timetable} className="dashboard-link" aria-label="查看课表">
              {now.toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai", month: "numeric", day: "numeric", weekday: "short" })}
              <ArrowRight size={14} />
            </PageLink>
          </PanelHeading>
          <div className="home-appointments">
            {rows.map(row => row.content)}
            {later && <ClassLink item={later} next now={now} />}
            {!rows.length && !later && <p>今天没有课程</p>}
          </div>
        </>}
        {exams && <>
          <PanelHeading>
            <h3><ClipboardList size={18} />{showClasses ? "近期考试" : "考试安排"}</h3>
            <PageLink href={fullExams} className="dashboard-link">全部考试<ArrowRight size={14} /></PageLink>
          </PanelHeading>
          <div className="home-appointments">
            {upcoming.slice(0, showClasses ? 3 : 6).map(event => (
              <ExamLink key={event.key} event={event} className="home-exam"
                day={event.date ? dayLabel(event.date, now) : ""} />
            ))}
            {!upcoming.length && <p>{events.length ? "暂无其他考试" : "暂无近期考试"}</p>}
          </div>
        </>}
      </Panel>
    </aside>
  );
}
