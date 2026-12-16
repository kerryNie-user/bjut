import { useState } from 'react';
import { Search, X } from 'lucide-react';
import type { LearningCourse } from '../learning-status';
import { Button } from './ui/Button';

export function filterCourses(courses: LearningCourse[], query: string) {
  const normalize = (s: string) => s.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  return courses.filter(course => normalize(course.name).includes(normalize(query)));
}

export function CourseSearch({ query, onChange }: { query: string; onChange: (value: string) => void }) {
  return <div className="learning-search">
    <Search size={14} aria-hidden="true" />
    <input type="search" placeholder="搜索课程" aria-label="搜索课程" value={query} onChange={event => onChange(event.target.value)} />
    {query && <button type="button" aria-label="清空搜索" onClick={() => onChange('')}><X size={14} aria-hidden="true" /></button>}
  </div>;
}

export function LearningCoursePicker({ courses, selected, disabled, onSave, onCancel }: {
  courses: LearningCourse[];
  selected: string[];
  disabled: boolean;
  onSave: (ids: string[]) => void;
  onCancel: () => void;
}) {
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState(new Set(selected));
  const shown = filterCourses(courses, query);

  function toggle(id: string) {
    const next = new Set(draft);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setDraft(next);
  }

  return <section className="panel learning-picker" aria-label="选择在学课程">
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
      <button type="button" className="learning-text-action" disabled={disabled || !draft.size} onClick={() => setDraft(new Set())}>清空选择</button>
    </div>
    <div className="learning-choices">
      {shown.map(course => <label key={course.id}>
        <input type="checkbox" checked={draft.has(course.id)} disabled={disabled} onChange={() => toggle(course.id)} />
        <span>{course.name}</span>
      </label>)}
      {!shown.length && <p className="course-check">没有匹配的课程</p>}
    </div>
  </section>;
}
