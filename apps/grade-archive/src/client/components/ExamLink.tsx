import { clockLabel, type ExamEvent } from "../../domain/agenda";
import { examHref } from "../agenda-links";
import { Anchor, PageLink } from "./ui";

// 周课表与总览中的考试都能直达对应教务记录或学习通测验。
export function ExamLink({ event, day, className }: { event: ExamEvent; day?: string; className: string }) {
  const time = event.start == null ? "时间待定" : [
    (event.source === "学习通" && event.task.estimated ? "约 " : "") + clockLabel(event.start),
    event.end != null ? clockLabel(event.end) : "",
  ].filter(Boolean).join("–");
  const place = event.source === "学习通" ? "学习通" : [
    event.exam.location || "考场待定",
    event.exam.seat.trim() && "座位号 " + event.exam.seat.trim(),
  ].filter(Boolean).join(" · ");
  const content = <>
    <time>{day && day + " "}<b>{time}</b></time>
    <strong>{event.title}</strong>
    <span>{place}</span>
  </>;
  return event.source === "教务" ? (
    <PageLink className={className} href={examHref(event)}>{content}</PageLink>
  ) : (
    <Anchor className={className} href={examHref(event)} target="_blank" rel="noreferrer">{content}</Anchor>
  );
}
