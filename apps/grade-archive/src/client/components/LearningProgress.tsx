import { List, Pause, Play, X } from "lucide-react";
import { Action, PopupButton, ProgressMeter, ProgressNotice } from "./ui";
import { useLearningStatus } from "../hooks/useLearningStatus";
import { isLearningJobActive, learningJobProgress, learningJobTitle } from "../learning-status";
import "../learning.css";

export function LearningProgress() {
  const { status, pending, control } = useLearningStatus();
  const job = status?.job;
  if (!job || !isLearningJobActive(job)) return null;
  const progress = learningJobProgress(job);
  const currentCourses = job.activeCourses?.length ? job.activeCourses : job.course ? [job.course] : [];
  return (
    <ProgressNotice operation="learning-task" label={learningJobTitle(job)}>
      <div className="learning-top-progress">
        <div className="download-status">
          <div className="learning-progress-status" role="status" aria-label="学习通任务进度">
            <span className={job.state === "running" ? "status-dot working" : "status-dot"} />
            <span title={learningJobTitle(job)} data-count={progress.value + "/" + progress.total}>
              {learningJobTitle(job)} · {progress.value}/{progress.total}
            </span>
            <ProgressMeter
              aria-label={progress.label}
              max={Math.max(progress.total, 1)}
              value={progress.value}
            />
          </div>
          {job.state === "running" && (
            <Action disabled={pending} aria-label="暂停学习通任务" onClick={() => void control("pause")}>
              <Pause aria-hidden="true" size={14} />
              <span>暂停</span>
            </Action>
          )}
          {(job.state === "paused" || job.state === "pausing") && (
            <Action disabled={pending} aria-label="继续学习通任务" onClick={() => void control("resume")}>
              <Play aria-hidden="true" size={14} />
              <span>继续</span>
            </Action>
          )}
          <Action
            disabled={pending || job.state === "cancelling"}
            aria-label="取消学习通任务"
            onClick={() => void control("cancel")}
          >
            <X aria-hidden="true" size={15} />
            <span>取消</span>
          </Action>
          <PopupButton
            className="learning-task-details"
            aria-label="学习通任务详情"
            panelClass="learning-task-popover"
            panelLabel="学习通任务信息"
            maxHeight={380}
            panel={
              <>
                <h3>{learningJobTitle(job)}</h3>
                <p>
                  已完成 {progress.value} / {progress.total} {progress.unit}
                  {job.concurrency ? ` · ${job.concurrency} 路并发查询` : ""}
                </p>
                {currentCourses.length > 0 && (
                  <div>
                    <h4>当前处理课程</h4>
                    <ul>
                      {currentCourses.map((course, index) => (
                        <li key={index}>{course}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {job.file && <p>当前文件：{job.file}</p>}
                {!!job.errors?.length && (
                  <div className="learning-task-errors">
                    <h4>未完成原因</h4>
                    <ul>
                      {job.errors.map((message, index) => (
                        <li key={index}>{message}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            }
          >
            <List aria-hidden="true" size={15} />
            <span>{job.errors?.length ? `${job.errors.length} 项问题` : "详情"}</span>
          </PopupButton>
        </div>
      </div>
    </ProgressNotice>
  );
}
