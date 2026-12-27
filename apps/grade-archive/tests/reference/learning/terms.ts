import { describeSemester } from '../../../src/domain/semester.js';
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
  // Apply an explicit title term before source precedence so an unrelated
  // timetable term cannot prevent a reliable match in grade history.
  const eligibleTimetable=details.term?timetable.filter(row=>row.termCode===details.term):timetable;
  const eligibleGrades=details.term?grades.filter(row=>row.termCode===details.term):grades;
  let source='课表名称';let matches=eligibleTimetable.filter(row=>courseNameKey(row.name)===key);
  if(!matches.length){matches=eligibleGrades.filter(row=>courseNameKey(row.name)===key);source='成绩名称';}
  if(!matches.length){
   // Only remove explicit scheduling notes; preserve subject qualifiers and level numbers.
   matches=eligibleTimetable.filter(row=>titleDetails(row.name).key===details.key);source='课表备注规范化';
   if(!matches.length){matches=eligibleGrades.filter(row=>titleDetails(row.name).key===details.key);source='成绩备注规范化';}
  }
  if(!matches.length){
   // A missing level suffix can match only one distinct course among eligible
   // terms (all terms when the title does not specify one).
   // Never equate two explicitly different levels, or use substring/edit-distance matching.
   const candidates=eligibleTimetable.filter(row=>{
    const other=titleDetails(row.name).key;
    return !/[ivx]+$/.test(details.key)&&other.replace(/[ivx]+$/,'')===details.key&&other!==details.key;
   });
   if(new Set(candidates.map(row=>titleDetails(row.name).key)).size===1){matches=candidates;source='课表唯一级别补全';}
  }
  const terms=new Map(matches.map(row=>[row.termCode,row]));
  const match=terms.size===1?[...terms.values()][0]:undefined;
  if(!match)return {...course,termCode:null,termName:terms.size>1?'学期待确认':'未匹配学期',matchedCourse:null,matchMethod:null};
  const display=describeSemester(match.termCode,match.termName);
  return {...course,termCode:match.termCode,termName:[display.academicYear,display.season].filter(Boolean).join(' · '),matchedCourse:match.name,matchMethod:source};
 });
}
