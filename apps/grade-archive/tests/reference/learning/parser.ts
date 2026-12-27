import { load } from "cheerio";
import type { DownloadItem } from "./downloads.js";
export interface LearningCourse { id: string; name: string; url: string; courseId: string; classId: string; cpi: string; }
export function trustedUrl(value: string, base: string) {
 const url = new URL(value, base);
 if (url.protocol === "http:") url.protocol = "https:";
 if (url.protocol !== "https:" || !(url.hostname === "chaoxing.com" || url.hostname.endsWith(".chaoxing.com")) || url.username || url.password || (url.port && url.port !== "443")) throw new Error(`学习通返回了未支持的链接地址（${url.protocol}//${url.hostname}${url.port ? ":"+url.port : ""}）`);
 return url.href;
}
export function parseCourses(html: string, base: string) {
 const $ = load(html); const courses = new Map<string, LearningCourse>();
 $('a[href*="stucoursemiddle"]').each((_, el) => {
  const url = new URL(trustedUrl($(el).attr("href")!,base));
  const courseId=url.searchParams.get("courseid") ?? "";
  const classId=url.searchParams.get("clazzid") ?? "";
  const cpi=url.searchParams.get("cpi") ?? "";
  const name=$(el).attr("title")?.trim() || $(el).text().trim();
  if (!name || !/^\d+$/.test(courseId) || !/^\d+$/.test(classId) || !/^\d+$/.test(cpi)) return;
  const id=`${courseId}-${classId}`;
  courses.set(id,{id,name,url:url.href,courseId,classId,cpi});
 });
 const folders = $('[id^="folder_"]').map((_,el)=>$(el).attr('id')!.replace('folder_','')).get().filter(id=>/^\d+$/.test(id));
 return {courses:[...courses.values()],folders:[...new Set(folders)]};
}
export function parseMaterials(html: string, base: string, course: LearningCourse) {
 const $=load(html); const items:DownloadItem[]=[]; const folders:{id:string;name:string}[]=[]; const unavailable:string[]=[];
 $('.dataBody_td[id][type]').each((_,el)=>{
  const row=$(el); const id=row.attr('id')!; const name=row.attr('dataname') || row.find('.rename_title').text().trim();
  if (!/^\d+$/.test(id) || !name) return;
  if(row.attr('type')==='afolder'){folders.push({id,name});return;}
  const href=row.find('.operate_down a[href]').attr('href')?.trim();
  if (!href || /^(?:#|javascript:)/i.test(href) || row.attr('isdown')==='0') {unavailable.push(name);return;}
  items.push({id,courseId:course.id,courseName:course.name,name,version:row.attr('objectid') || id,url:trustedUrl(href,base)});
 });
 const params:Record<string,string>={};
 $('input[id],input[name]').each((_,el)=>{
  const input = $(el);
  const key = input.attr('id') || input.attr('name')!;
  if (['courseid','classId','cpi','enc','t','ut','dataId','dataName','microTopicId','pageCount','totalPage','totalPages'].includes(key)) {
   params[key] = input.attr('value') ?? '';
  }
 });
 return {items,folders,unavailable,params};
}
