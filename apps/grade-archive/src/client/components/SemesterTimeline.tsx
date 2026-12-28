import { Action } from "./ui";
import { describeSemester } from "../../domain/semester.js";
import "../semester-timeline.css";

export interface SemesterTimelineItem {
  readonly termCode: string;
  readonly termName: string;
  readonly courseCount: number;
}

interface SemesterTimelineProps {
  readonly items: readonly SemesterTimelineItem[];
  readonly selectedTermCode: string | null;
  readonly disabled: boolean;
  readonly onSelect: (termCode: string) => void;
}

export function SemesterTimeline({ items, selectedTermCode, disabled, onSelect }: SemesterTimelineProps) {
  if (items.length === 0) return null;
  return <nav className="semester-timeline" aria-label="学期时间轴">
    {items.map((item) => {
      const display = describeSemester(item.termCode, item.termName);
      const title = display.season === null
        ? display.academicYear
        : `${display.academicYear} ${display.season}`;
      return <Action
        className="semester-node"
        key={item.termCode}
        aria-label={`${title}，${item.courseCount} 门课程`}
        aria-pressed={item.termCode === selectedTermCode}
        disabled={disabled}
        onClick={() => onSelect(item.termCode)}
      >
        <i aria-hidden="true" />
        <span><strong>{display.academicYear}</strong>{display.season === null ? null : <small>{display.season}</small>}</span>
        <b>{item.courseCount} 门</b>
      </Action>;
    })}
  </nav>;
}
