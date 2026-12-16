import { describe,it,expect,vi } from 'vitest';
import { LearningScanner } from './scanner.js';
import type { LearningSession } from './session.js';
const course={id:'1-2',name:'课程',url:'https://mooc2-ans.chaoxing.com/course',courseId:'1',classId:'2',cpi:'3'};
const row=(id:string)=>`<ul class="dataBody_td" id="${id}" type="ppt" dataname="课件.ppt" isdown="1"><li class="operate_down"><a href="/download/${id}">下载</a></li></ul>`;
describe('资料递归扫描',()=>{
 it('扫描分页、嵌套目录并保留层级，不进入教师课件',async()=>{
 const text=vi.fn(async(url:string)=>{const u=new URL(url);let html='';
 if(u.pathname==='/course')html='<iframe src="/coursedata/stu-datalist"></iframe>';
 else if(u.searchParams.get('dataId')==='10')html=`<div class="dataBody">${row('3')}</div>`;
 else if(u.searchParams.get('pages')==='2')html=`<div class="dataBody">${row('2')}</div>`;
 else html=`<div class="dataBody">${row('1')}<ul class="dataBody_td" id="10" type="afolder" dataname="子目录"></ul><ul type="tch-courseware">教师课件</ul></div><input id="totalPages" value="2">`;
 return {html,url};});
 const scanner=new LearningScanner({text} as unknown as LearningSession);const pages=[];
 for await(const p of scanner.materials(course,new AbortController().signal))pages.push(p);
 expect(pages.flatMap(p=>p.items).map(i=>i.id)).toEqual(['1','3','2']);expect(pages[1]!.items[0]!.folders).toEqual(['子目录']);expect(text).toHaveBeenCalledTimes(4);
 });
 it('逐页报告完整路径，包括空文件夹和仅含不可下载资料的目录', async () => {
  const folder = (id: number, name: string) => `<ul class="dataBody_td" id="${id}" type="afolder" dataname="${name}"></ul>`;
  const text = vi.fn(async (url: string) => {
   if (url === course.url) return { url, html: '<iframe src="/coursedata/stu-datalist"></iframe>' };
   const id = new URL(url).searchParams.get('dataId');
   if (id === '20') return { url, html: '<div class="NoResult">暂无文件</div>' };
   const content = id === '10' ? folder(20, '空目录') + folder(30, '限阅')
    : id === '30' ? '<ul class="dataBody_td" id="31" type="pdf" dataname="讲义.pdf" isdown="0"></ul>'
    : folder(10, '实验');
   return { url, html: `<div class="dataBody">${content}</div>` };
  });
  const scanner = new LearningScanner({ text } as unknown as LearningSession);
  const pages = [];
  for await (const page of scanner.materials(course, new AbortController().signal)) pages.push(page);
  expect(pages).toEqual([
   { path: [], folders: [['实验']], items: [], unavailable: [] },
   { path: ['实验'], folders: [['实验', '空目录'], ['实验', '限阅']], items: [], unavailable: [] },
   { path: ['实验', '空目录'], folders: [], items: [], unavailable: [] },
   { path: ['实验', '限阅'], folders: [], items: [], unavailable: ['讲义.pdf'] },
  ]);
 });
 it('子目录分页沿用页数和目录标识，忽略重复出现的同一目录', async () => {
  const folder = '<ul class="dataBody_td" id="10" type="afolder" dataname="专题 A &amp; B"></ul>';
  const text = vi.fn(async (url: string) => {
   if (url === course.url) return { url, html: '<iframe src="/coursedata/stu-datalist"></iframe>' };
   const params = new URL(url).searchParams;
   if (!params.has('dataId')) return { url, html: `<div class="dataBody">${folder}</div>` };
   const page = params.get('pages')!;
   const count = page === '1' ? '<input name="pageCount" value="3">' : '';
   return { url, html: `<div class="dataBody">${row(page)}${folder}</div>${count}
    <input id="dataId" value=""><input id="dataName" value=""><input id="enc" value="enc-${page}">` };
  });
  const scanner = new LearningScanner({ text } as unknown as LearningSession);
  const pages = [];
  for await (const page of scanner.materials(course, new AbortController().signal)) pages.push(page);
  expect(pages.flatMap(p => p.folders)).toEqual([['专题 A & B']]);
  expect(pages.flatMap(p => p.items).map(i => [i.id, i.folders])).toEqual(
   ['1', '2', '3'].map(id => [id, ['专题 A & B']]),
  );
  const last = new URL(text.mock.calls.at(-1)![0]).searchParams;
  expect(Object.fromEntries(last)).toMatchObject({ dataId: '10', dataName: '专题 A & B', pages: '3', enc: 'enc-2' });
  expect(text).toHaveBeenCalledTimes(5);
 });
 it('空目录正常完成，登录页明确报错',async()=>{
 for(const [html,ok] of [['<div class="NoResult">暂无文件</div>',true],['<form>请登录</form>',false]] as const){
 const scanner=new LearningScanner({text:async(url:string)=>({html:url===course.url?'<iframe src="/coursedata/stu-datalist"></iframe>':html,url})} as LearningSession);
 const run=async()=>{const items=[];for await(const p of scanner.materials(course,new AbortController().signal))items.push(...p.items);return items;};
 if(ok)expect(await run()).toEqual([]);else await expect(run()).rejects.toThrow('未正常返回');
 }
 });
});
it('直接获取课程列表并递归课程文件夹，不依赖首页动态 iframe',async()=>{
 const text=vi.fn(async(url:string,init?:RequestInit)=>{if(!init)return {url,html:'<input id="filterFid" value="">'};const folder=(init.body as URLSearchParams).get('courseFolderId');return {url,html:folder==='0'?'<div id="folder_7"></div>':'<a title="课程A" href="https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=1&clazzid=2&cpi=3">课程A</a>'};});
 const courses=await new LearningScanner({text} as unknown as LearningSession).courses();expect(courses.map(c=>c.name)).toEqual(['课程A']);expect(text).toHaveBeenCalledTimes(3);expect(text.mock.calls.slice(1).every(([url])=>url.endsWith('/visit/courselistdata'))).toBe(true);
});

import { LearningJobControl } from './job-control.js';
it('pauses the real scanner at the next page request and resumes without rereading earlier pages', async () => {
 let release!:()=>void;
 let state='running';
 const control=new LearningJobControl(next=>{state=next;});
 const requests:string[]=[];
 const text=vi.fn(async(url:string)=>{
  requests.push(url);
  if(url===course.url)return {url,html:'<iframe src="/coursedata/stu-datalist"></iframe>'};
  if(new URL(url).searchParams.get('pages')==='2')return {url,html:`<div class="dataBody">${row('2')}</div>`};
  await new Promise<void>(resolve=>{release=resolve;});
  return {url,html:`<div class="dataBody">${row('1')}</div><input id="totalPages" value="2">`};
 });
 const scanner=new LearningScanner({text} as unknown as LearningSession,control);
 const run=async()=>{const ids:string[]=[];for await(const page of scanner.materials(course,control.signal))ids.push(...page.items.map(item=>item.id));return ids;};
 const task=run();
 await vi.waitFor(()=>expect(requests).toHaveLength(2));
 control.pause(); expect(state).toBe('pausing');
 release();
 await vi.waitFor(()=>expect(state).toBe('paused'));
 expect(requests).toHaveLength(2);
 control.resume();
 expect(await task).toEqual(['1','2']);
 expect(requests).toHaveLength(3);
 expect(new URL(requests[2]!).searchParams.get('pages')).toBe('2');
});
