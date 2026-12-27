import { chapterPages } from './chapters.js';
import { homeworkPages } from './homework.js';
import { load } from 'cheerio';
import { parseCourses, parseMaterials, trustedUrl, type LearningCourse } from './parser.js';
import { LearningSession } from './session.js';
import type { DownloadItem } from './downloads.js';
import type { LearningJobControl } from './job-control.js';

export interface MaterialPage {
  path: string[];
  folders: string[][];
  items: DownloadItem[];
  unavailable: string[];
}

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
 chapters(course: LearningCourse, signal: AbortSignal) {
  return chapterPages(course, url => this.text(url, { signal }));
 }
 homework(course: LearningCourse, signal: AbortSignal) {
  return homeworkPages(course, url => this.text(url, { signal }));
 }
 async *materials(course: LearningCourse, signal: AbortSignal): AsyncGenerator<MaterialPage> {
  const page=await this.text(course.url,{signal});const $=load(page.html);
  const direct=$('[src],[href],[data-url]').map((_,e)=>$(e).attr('src')||$(e).attr('href')||$(e).attr('data-url')||'').get().find(s=>s.includes('/coursedata/stu-datalist'));
  let base:URL;
  if(direct)base=new URL(trustedUrl(direct,page.url));
  else {
   base=new URL('/mooc2-ans/coursedata/stu-datalist',origin);
   const current=new URL(page.url);
   for(const [k,v] of Object.entries({courseid:course.courseId,clazzid:course.classId,cpi:course.cpi,ut:'s',t:current.searchParams.get('t')||'',stuenc:$('#stuenc').attr('value')||current.searchParams.get('enc')||''}))base.searchParams.set(k,v);
  }
  const queue = [{ url: base, path: [] as string[], total: 1 }];
  const seenFolders = new Set([base.searchParams.get('dataId')]);
  let pageCount = 0;
  while (queue.length) {
   signal.throwIfAborted();
   if (++pageCount > 10000) throw new Error('资料目录过多，扫描已停止');
   const entry = queue.shift()!;
   const result = await this.text(entry.url.href, { signal });
   const dom = load(result.html);
   if (!dom('.dataBody,#courseDataContent,.NoResult').length) {
    throw new Error('资料页面未正常返回，可能登录已过期；未将其视为空课程');
   }
   const { items, unavailable, folders, params } = parseMaterials(result.html, result.url, course);
   const current = Number(entry.url.searchParams.get('pages') || 1);
   const total = Number(params.pageCount || params.totalPage || params.totalPages || entry.total);
   if (!Number.isInteger(total) || total < 0 || total > 10000 || !Number.isInteger(current) || current < 1) {
    throw new Error('资料分页信息异常');
   }
   const nextBase = new URL(entry.url);
   for (const [key, value] of Object.entries(params)) {
    // Keep the requested folder when a page contains empty or stale hidden fields.
    if (/page/i.test(key) || (entry.path.length && (key === 'dataId' || key === 'dataName'))) continue;
    nextBase.searchParams.set(key, value);
   }
   const children: string[][] = [];
   for (const folder of folders) {
    if (seenFolders.has(folder.id)) continue;
    seenFolders.add(folder.id);
    const url = new URL(nextBase);
    url.searchParams.set('dataId', folder.id);
    url.searchParams.set('dataName', folder.name);
    url.searchParams.set('pages', '1');
    const path = [...entry.path, folder.name];
    children.push(path);
    queue.push({ url, path, total: 1 });
   }
   if (current < total) {
    nextBase.searchParams.set('pages', String(current + 1));
    queue.push({ url: nextBase, path: entry.path, total });
   }
   yield {
    path: entry.path, folders: children, unavailable,
    items: items.map(item => ({ ...item, folders: entry.path })),
   };
  }
 }
}
