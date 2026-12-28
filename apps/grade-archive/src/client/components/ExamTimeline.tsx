import { Action, Anchor, Button, DataTable, Dialog, Panel } from "./ui";
import { ArrowUpRight, ChevronRight, Link2 } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import type { Exam } from "../../domain/exams";
import { clockLabel, type ExamEvent } from "../../domain/agenda";
import { useStoredValue } from "../hooks/useStoredValue";
import { taskHref } from "../agenda-links";

function ExamTime({ value }: { value: string }) {
  const match = /^(\d{4}-\d{2}-\d{2})[( （](\d{1,2}:\d{2}[-–]\d{1,2}:\d{2})[)）]?$/.exec(value);
  if (!match) return value || "时间待定";
  const date = new Date(match[1] + "T00:00:00Z");
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== match[1]) return value;
  return (
    <>
      <time dateTime={match[1]}>
        {match[1]} {date.toLocaleDateString("zh-CN", { timeZone: "UTC", weekday: "short" })}
      </time>{" "}
      <strong>{match[2]}</strong>
    </>
  );
}

function ExamSeat({ value = "" }: { value?: string }) {
  const seat = value.trim();
  if (!seat) return <td className="exam-na">—</td>;
  return (
    <td className="exam-seat">
      <span>座位号 </span>
      {seat}
    </td>
  );
}

export function ExamTimeline({
  events,
  official,
  scope,
  focus,
}: {
  events: ExamEvent[];
  official: Exam[];
  scope: string;
  focus: string | null;
}) {
  const [marked, setMarked] = useStoredValue(
    "bjut:duplicate-exams:" + scope,
    z.record(z.string(), z.string()),
    {},
  );
  const [choice, setChoice] = useState<ExamEvent | null>(null);
  const showSeat = events.some((e) => e.source === "教务" && e.exam.seat.trim());
  return (
    <Panel as="div" className="exam-list">
      <DataTable className="exam-table" aria-label="考试安排">
        <thead>
          <tr>
            <th scope="col">考试时间</th>
            <th scope="col">课程 / 测验</th>
            <th scope="col">{events.some((e) => e.source === "学习通") ? "考场 / 状态" : "考试地点"}</th>
            {showSeat && <th scope="col">座位号</th>}
            <th scope="col">来源</th>
          </tr>
        </thead>
        <tbody>
          {events.map((e) =>
            e.source === "教务" ? (
              <tr key={e.key} className={focus === e.title ? "exam-focus" : ""}>
                <td className="exam-time">
                  <ExamTime value={e.exam.time} />
                </td>
                <td className="exam-course">
                  <strong>{e.title}</strong>
                  {e.exam.courseCode && <small>{e.exam.courseCode}</small>}
                </td>
                <td className="exam-location">
                  {e.exam.location || "地点待定"}
                  {e.exam.campus && !e.exam.location.includes(e.exam.campus) && <small>{e.exam.campus}</small>}
                </td>
                {showSeat && <ExamSeat value={e.exam.seat} />}
                <td className="exam-source">教务</td>
              </tr>
            ) : (
              <tr key={e.key}>
                <td className="exam-time">
                  {e.start == null ? (
                    "时间未知"
                  ) : (
                    <>
                      <time>{e.date}</time>
                      <strong>{clockLabel(e.start)}</strong>
                    </>
                  )}
                </td>
                <td className="exam-course">
                  <Anchor href={taskHref("exam", e.task.id)} target="_blank" rel="noreferrer">
                    <strong>{e.title}</strong>
                    <ArrowUpRight size={14} />
                  </Anchor>
                  {e.task.course && <small>{e.task.course}</small>}
                </td>
                <td className="exam-location">
                  {e.task.status || "状态未知"}
                  {!!official.length && (
                    <Action
                      className="exam-match"
                      aria-label={(marked[e.key] ? "查看重复标记 " : "标记重复 ") + e.title}
                      title={marked[e.key] || "与教务考试核对"}
                      onClick={() => setChoice(e)}
                    >
                      <Link2 size={14} />
                      {marked[e.key] ? "已标重复" : null}
                    </Action>
                  )}
                </td>
                {showSeat && <ExamSeat />}
                <td className="exam-source is-task">学习通</td>
              </tr>
            ),
          )}
        </tbody>
      </DataTable>
      {choice && events.some((item) => item.key === choice.key) && (
        <Dialog title={"与哪场教务考试重复？"} close={() => setChoice(null)}>
          <p className="exam-selection">学习通 · {choice.title}</p>
          {marked[choice.key] && (
            <Button
              onClick={() => {
                const next = { ...marked };
                delete next[choice.key];
                setMarked(next);
                setChoice(null);
              }}
            >
              撤销与{marked[choice.key]}的标记
            </Button>
          )}
          {official.map((exam, i) => (
            <Action
              className="sheet-row"
              key={i}
              onClick={() => {
                setMarked({ ...marked, [choice.key]: [exam.name, exam.time].filter(Boolean).join(" ") });
                setChoice(null);
              }}
            >
              <span>
                {exam.name}
                <small>
                  {exam.time} · {exam.location}
                </small>
              </span>
              <ChevronRight size={15} />
            </Action>
          ))}
        </Dialog>
      )}
    </Panel>
  );
}
