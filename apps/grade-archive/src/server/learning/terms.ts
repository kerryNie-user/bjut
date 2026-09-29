import { describeSemester } from '../../domain/semester.js';
export interface TermReference {name:string;termCode:string;termName:string}
export function courseNameKey(name:string){return name.normalize('NFKC').replace(/置顶\s*$/,'').replace(/[\s·・]/g,'').toLowerCase();}
function titleDetails(name:string){
 const normalized=name.normalize('NFKC');
 const term=normalized.match(/\((\d{4}-\d{4}-[12])\s*(?:全部课堂)?\)/)?.[1];
 const cleaned=normalized.replace(/\(\d{4}-\d{4}-[12]\s*(?:全部课堂)?\)/g,'').replace(/\s+(?:周|星期)[一二三四五六日天]\s*$/,'');
 return {key:courseNameKey(cleaned),term};
}
export function assignCourseTerms<T extends {name:string}>(courses:T[],timetable:TermReference[],grades:TermReference[]=[]){
 return courses.map(course=>{
  const key=courseNameKey(course.name);const details=titleDetails(course.name);
  let source='课表名称';let matches=timetable.filter(row=>courseNameKey(row.name)===key);
  if(!matches.length){matches=grades.filter(row=>courseNameKey(row.name)===key);source='成绩名称';}
  if(!matches.length){
   // Only remove explicit scheduling notes; preserve subject qualifiers and level numbers.
   matches=timetable.filter(row=>titleDetails(row.name).key===details.key);source='课表备注规范化';
   if(!matches.length){matches=grades.filter(row=>titleDetails(row.name).key===details.key);source='成绩备注规范化';}
  }
  if(!matches.length){
   // A missing level suffix can match only one distinct course, across all terms.
   // Never equate two explicitly different levels, or use substring/edit-distance matching.
   const candidates=timetable.filter(row=>{
    const other=titleDetails(row.name).key;
    return !/[ivx]+$/.test(details.key)&&other.replace(/[ivx]+$/,'')===details.key&&other!==details.key;
   });
   if(new Set(candidates.map(row=>titleDetails(row.name).key)).size===1){matches=candidates;source='课表唯一级别补全';}
  }
  if(details.term)matches=matches.filter(row=>row.termCode===details.term);
  const terms=new Map(matches.map(row=>[row.termCode,row]));
  const match=terms.size===1?[...terms.values()][0]:undefined;
  if(!match)return {...course,termCode:null,termName:terms.size>1?'学期待确认':'未匹配学期',matchedCourse:null,matchMethod:null};
  const display=describeSemester(match.termCode,match.termName);
  return {...course,termCode:match.termCode,termName:[display.academicYear,display.season].filter(Boolean).join(' · '),matchedCourse:match.name,matchMethod:source};
 });
}
