import { Action, Anchor, ControlLabel, IconButton, Input, PageLink, Panel, SegmentedControl, Select } from "./ui";
import { ArrowUpRight, FolderOpen, RefreshCw, Search } from "lucide-react";
import { z } from "zod";
import { clockLabel, dayLabel } from "../../domain/agenda";
import { matchingTasks, overdue, taskFilters, type TaskFilter } from "../../domain/learning-tasks";
import { shanghaiDate } from "../../domain/timetable";
import { useLearningTasks } from "../hooks/useAgenda";
import { useClock } from "../hooks/useCachedResource";
import { useStoredValue } from "../hooks/useStoredValue";
import type { LearningCourse } from "../learning-status";
import { taskHref } from "../agenda-links";

const keys = Object.keys(taskFilters) as TaskFilter[];
export function HomeworkList({
  libraryId,
  courses,
  showFiles,
}: {
  libraryId: string;
  courses: LearningCourse[];
  showFiles: (id: string, title: string) => void;
}) {
  const now = useClock();
  const tasks = useLearningTasks("work");
  const key = "bjut:work:" + libraryId;
  const [filter, setFilter] = useStoredValue<TaskFilter>(key + ":filter", z.enum(keys), "pending");
  const [query, setQuery] = useStoredValue(key + ":query", z.string(), "");
  const [current, setCurrent] = useStoredValue(key + ":current", z.boolean(), false);
  const byId = new Map(courses.map(c => [c.id, c]));
  const ids = new Set(tasks.data?.currentCourseIds);
  const items = (tasks.data?.items ?? []).filter(task => !current || (task.courseId && ids.has(task.courseId)));
  const displayName = (task: typeof items[number]) => (task.courseId && byId.get(task.courseId)?.name) || task.course;
  const visible = matchingTasks(items, filter, now).filter((item) =>
    (item.title + " " + item.course + " " + displayName(item)).toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <Panel aria-label="作业清单">
      <div className="work-toolbar">
        <SegmentedControl className="learning-switch work-scope" aria-label="作业课程范围">
          <Action aria-pressed={current} onClick={() => setCurrent(true)}>本学期</Action>
          <Action aria-pressed={!current} onClick={() => setCurrent(false)}>全部课程</Action>
        </SegmentedControl>
        <Select
          aria-label="截止时间与提交状态"
          value={filter}
          onChange={(value) => setFilter(value as TaskFilter)}
          options={keys.map((value) => ({
            value,
            label: taskFilters[value] + " · " + matchingTasks(items, value, now).length,
          }))}
        />
        <ControlLabel className="learning-search">
          <Search size={15} />
          <Input
            aria-label="搜索作业"
            value={query}
            placeholder="搜索作业或课程"
            onChange={(e) => setQuery(e.target.value)}
          />
        </ControlLabel>
        <span className="work-stamp">
          {tasks.error
            ? tasks.data
              ? "更新失败，已保留上次清单"
              : tasks.error
            : tasks.data
              ? "已检查 " + clockLabel(Date.parse(tasks.data.checkedAt))
              : null}
        </span>
        <IconButton aria-label="刷新作业清单" onClick={tasks.reload} disabled={!tasks.allowed || tasks.loading}>
          <RefreshCw size={16} className={tasks.loading ? "spin" : ""} />
        </IconButton>
      </div>
      {!tasks.allowed ? (
        <div className="learning-empty">
          请先在<PageLink href="/settings#learning-account">设置</PageLink>中登录学习通
        </div>
      ) : visible.length ? (
        visible.map((task) => {
          const time = task.at ? new Date(task.at) : null;
          const due = time ? shanghaiDate(time) : null;
          return (
            <div className="work-row" key={task.id}>
              <div className="work-name">
                <strong>{task.title}</strong>
                <small>{displayName(task) || "未标明课程"}</small>
              </div>
              <span className={"work-state " + task.state}>{task.status || "提交状态未知"}</span>
              <span
                className={"work-time" + (overdue(task, now) ? " overdue" : "")}
                title={time?.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}
              >
                {time && due ? (
                  <>
                    {overdue(task, now) ? "已截止 · " : ""}
                    {task.estimated ? "约 " : ""}
                    {dayLabel(due, now)} {clockLabel(time)}
                  </>
                ) : (
                  "时间未知"
                )}
              </span>
              <div className="work-actions">
                {task.courseId && (
                  <Action className="learning-text-action" onClick={() => showFiles(task.courseId!, task.title)}>
                    <FolderOpen size={15} />
                    作业资料
                  </Action>
                )}
                <Anchor
                  className="learning-text-action"
                  href={taskHref("work", task.id)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {task.direct ? "原任务" : "作业列表"}
                  <ArrowUpRight size={14} />
                </Anchor>
              </div>
            </div>
          );
        })
      ) : (
        <p className="learning-empty" role="status">
          {tasks.loading
            ? "正在读取作业…"
            : tasks.error && !tasks.data
              ? "暂时无法读取作业"
              : current && !ids.size ? "暂无匹配本学期的课程" : "没有符合条件的作业"}
        </p>
      )}
    </Panel>
  );
}
