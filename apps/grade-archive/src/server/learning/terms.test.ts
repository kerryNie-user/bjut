import {it,expect} from 'vitest';
import {assignCourseTerms} from './terms.js';
it('uses timetable terms, normalizes roman numerals and leaves ambiguous courses unresolved',()=>{
 const ref=(name:string,termCode:string)=>({name,termCode,termName:termCode});
 const result=assignCourseTerms([{name:'结构Ⅱ'},{name:'数学 置顶'},{name:'重复'},{name:'课外'}],[ref('结构II','2026-2027-1'),ref('重复','2024-2025-1'),ref('重复','2025-2026-1')],[ref('数学','2025-2026-2')]);
 expect(result.map(c=>c.termCode)).toEqual(['2026-2027-1','2025-2026-2',null,null]);expect(result[0]?.termName).toBe('2026–2027 · 秋季');expect(result[2]?.termName).toBe('学期待确认');
});
it('matches scheduling notes and uniquely omitted levels without confusing exams or distinct levels',()=>{
 const ref=(name:string,termCode='2025-2026-1')=>({name,termCode,termName:termCode});
 const input=['数字逻辑','物理实验（工）-2 周五','数字逻辑实验（2025-2026-1 全部课堂）','2024级本科新生“大学英语”统测','数字逻辑Ⅱ','物理实验（工）-1'].map(name=>({name}));
 const refs=[ref('数字逻辑Ⅰ'),ref('物理实验（工）-2'),ref('数字逻辑实验'),ref('大学英语（综合）')];
 expect(assignCourseTerms(input,refs).map(c=>c.termCode)).toEqual(['2025-2026-1','2025-2026-1','2025-2026-1',null,null,null]);
 expect(assignCourseTerms([{name:'数字逻辑'}],[...refs,ref('数字逻辑Ⅱ')])[0]?.termCode).toBeNull();
 expect(assignCourseTerms([{name:'数字逻辑实验（2024-2025-1 全部课堂）'}],refs)[0]?.termCode).toBeNull();
 expect(assignCourseTerms([{name:'数字逻辑'}],[...refs,ref('数字逻辑Ⅰ','2024-2025-1')])[0]?.termName).toBe('学期待确认');
});
