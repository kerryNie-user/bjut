import { Action, Button, Checkbox, ControlLabel, Input, Panel } from "./ui";
import { z } from 'zod';
import { useStoredValue } from '../hooks/useStoredValue';
import { Search, X } from 'lucide-react';
import type { LearningCourse } from '../learning-status';

export function filterCourses(courses: LearningCourse[], query: string) {
  const normalize = (s: string) => s.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  return courses.filter(course => normalize(course.name).includes(normalize(query)) || normalize(course.originalName ?? '').includes(normalize(query)));
}

export function CourseSearch({ query, onChange }: { query: string; onChange: (value: string) => void }) {
  return <div className="learning-search">
    <Search size={14} aria-hidden="true" />
    <Input type="search" placeholder="搜索课程" aria-label="搜索课程" value={query} onChange={event => onChange(event.target.value)} />
    {query && <Action aria-label="清空搜索" onClick={() => onChange('')}><X size={14} aria-hidden="true" /></Action>}
  </div>;
}

export function LearningCoursePicker({ storageKey, courses, selected, disabled, onSave, onCancel }: {
  storageKey: string;
  courses: LearningCourse[];
  selected: string[];
  disabled: boolean;
  onSave: (ids: string[]) => void;
  onCancel: () => void;
}) {
  const [query, setQuery] = useStoredValue(storageKey + ':draftSearch', z.string(), '');
  const [ids, setIds] = useStoredValue(storageKey + ':draft', z.array(z.string()), selected);
  const draft = new Set(ids.filter(id => courses.some(course => course.id === id)));
  const shown = filterCourses(courses, query);

  function toggle(id: string) {
    const next = new Set(draft);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setIds([...next]);
  }

  return <Panel aria-label="选择在学课程">
    <header className="learning-toolbar">
      <h3>选择在学课程</h3>
      <span className="course-check">已选 {draft.size} / {courses.length} 门</span>
      <div className="learning-tools">
        <Button disabled={disabled} onClick={onCancel}>取消</Button>
        <Button variant="primary" disabled={disabled} onClick={() => onSave([...draft])}>保存选择</Button>
      </div>
    </header>
    <div className="learning-toolbar learning-search-row">
      <CourseSearch query={query} onChange={setQuery} />
      <Action className="learning-text-action" disabled={disabled || !draft.size} onClick={() => setIds([])}>清空选择</Action>
    </div>
    <div className="learning-choices">
      {shown.map(course => <ControlLabel key={course.id}>
        <Checkbox checked={draft.has(course.id)} disabled={disabled} onChange={() => toggle(course.id)} />
        <span>{course.name}</span>
      </ControlLabel>)}
      {!shown.length && <p className="course-check">没有匹配的课程</p>}
    </div>
  </Panel>;
}
