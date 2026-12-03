import { load } from 'cheerio';
import { parseCourses, parseMaterials, trustedUrl, type LearningCourse } from './parser.js';
import { LearningSession } from './session.js';
import type { DownloadItem } from './downloads.js';
import type { LearningJobControl } from './job-control.js';
const origin='https://mooc2-ans.chaoxing.com';
export class LearningScanner {
 constructor(private session:LearningSession, private control?:LearningJobControl){}
 private text(url:string,init?:RequestInit) {
  const signal=this.control ? init?.signal ? AbortSignal.any([this.control.signal,init.signal]) : this.control.signal : init?.signal;
  const read=()=>this.session.text(url,signal?{...init,signal}:init);
  return this.control ? this.control.run(read) : read();
 }
 async courses() {
  const landing=await this.text(`${origin}/visit/interaction`);
  const form=load(landing.html);const initial=parseCourses(landing.html,landing.url);
  const found=new Map<string,LearningCourse>(initial.courses.map(c=>[c.id,c]));
  const queue=['0',...initial.folders];const visited=new Set<string>();
  while(queue.length){const folder=queue.shift()!;if(visited.has(folder))continue;visited.add(folder);
   if(visited.size>1000)throw new Error('课程目录过多，扫描已停止');
   const body=new URLSearchParams({courseType:'1',courseFolderId:folder,query:'',pageHeader:form('#stuPageHeader').attr('value')||'0',single:form('#single').attr('value')||'',superstarClass:form('#superstarClass').attr('value')||'',isFirefly:form('#isFirefly').attr('value')||'0',fid:form('#filterFid').attr('value')||'',from:form('#from').attr('value')||''});
   const result=await this.text(`${origin}/mooc2-ans/visit/courselistdata`,{method:'POST',body});
   if (/passport2\.chaoxing\.com\/login/.test(result.url) || /id=["'](?:phone|pwd)["']/.test(result.html)) throw new Error('学习通会话已失效，请重新登录');
   const parsed=parseCourses(result.html,result.url);parsed.courses.forEach(c=>found.set(c.id,c));queue.push(...parsed.folders);
  }
  return [...found.values()];
 }
 async *materials(course:LearningCourse,signal:AbortSignal):AsyncGenerator<{items:DownloadItem[];unavailable:string[]}> {
  const page=await this.text(course.url,{signal});const $=load(page.html);
  const direct=$('[src],[href],[data-url]').map((_,e)=>$(e).attr('src')||$(e).attr('href')||$(e).attr('data-url')||'').get().find(s=>s.includes('/coursedata/stu-datalist'));
  let base:URL;
  if(direct)base=new URL(trustedUrl(direct,page.url));
  else {
   base=new URL('/mooc2-ans/coursedata/stu-datalist',origin);
   const current=new URL(page.url);
   for(const [k,v] of Object.entries({courseid:course.courseId,clazzid:course.classId,cpi:course.cpi,ut:'s',t:current.searchParams.get('t')||'',stuenc:$('#stuenc').attr('value')||current.searchParams.get('enc')||''}))base.searchParams.set(k,v);
  }
  const queue=[{url:base.href,path:[] as string[]}];const visited=new Set<string>();
  while(queue.length){signal.throwIfAborted();const entry=queue.shift()!;if(visited.has(entry.url))continue;visited.add(entry.url);
   if(visited.size>10000)throw new Error('资料目录过多，扫描已停止');
   const result=await this.text(entry.url,{signal});const dom=load(result.html);
   if(!dom('.dataBody,#courseDataContent,.NoResult').length)throw new Error('资料页面未正常返回，可能登录已过期；未将其视为空课程');
   const parsed=parseMaterials(result.html,result.url,course);
   yield {items:parsed.items.map(i=>({...i,folders:entry.path})),unavailable:parsed.unavailable};
   const nextBase=new URL(entry.url);for(const [k,v] of Object.entries(parsed.params))if(!/page/i.test(k))nextBase.searchParams.set(k,v);
   for(const folder of parsed.folders){const u=new URL(nextBase);u.searchParams.set('dataId',folder.id);u.searchParams.set('dataName',folder.name);u.searchParams.set('pages','1');queue.push({url:u.href,path:[...entry.path,folder.name]});}
   const total=Number(parsed.params.pageCount||parsed.params.totalPage||parsed.params.totalPages||1);
   if(!Number.isInteger(total)||total>10000)throw new Error('资料分页信息异常');
   const current=Number(new URL(entry.url).searchParams.get('pages')||1);
   if(current<total){const u=new URL(nextBase);u.searchParams.set('pages',String(current+1));queue.push({url:u.href,path:entry.path});}
  }
 }
}
