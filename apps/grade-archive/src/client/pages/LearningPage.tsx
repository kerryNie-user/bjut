import { useEffect, useState } from 'react';
import { learningCall as call } from '../learning-api';
import '../learning.css';
interface Course {id:string;name:string;termCode?:string|null;termName?:string}
interface Status {loggedIn:boolean;busy:boolean;loginError?:string;courses:Course[];job:{state:string}}
export function LearningPage(){
 const [status,setStatus]=useState<Status|null>(null);const [pending,setPending]=useState(false);const [error,setError]=useState('');
 useEffect(()=>{let alive=true;let timer:ReturnType<typeof setTimeout>;const update=async()=>{try{const next=await call('');if(alive)setStatus(next);}catch(e){if(alive)setError(e instanceof Error?e.message:'状态获取失败');}finally{if(alive)timer=setTimeout(update,1500);}};void update();return()=>{alive=false;clearTimeout(timer);};},[]);
 async function download(items:Course[]){setPending(true);setError('');try{await call('/download',{courseIds:items.map(c=>c.id)});setStatus(await call(''));}catch(e){setError(e instanceof Error?e.message:'下载失败');}finally{setPending(false);}}
 const disabled=pending||status?.busy||status?.job.state==='running';const groups=new Map<string,Course[]>();
 for(const course of status?.courses??[]){const key=course.termCode??course.termName??'未匹配学期';groups.set(key,[...(groups.get(key)??[]),course]);}
 return <div className="learning-page">{error&&<p className="error-banner" role="alert">{error}</p>}{!status?.loggedIn&&<p role="status">{status?.busy?'正在读取课程…':status?.loginError||'请在设置中配置学习通账号'}</p>}
 {[...groups.entries()].sort(([a],[b])=>b.localeCompare(a)).sort(([a],[b])=>Number(!/^\d/.test(a))-Number(!/^\d/.test(b))).map(([term,items])=><section className="panel" key={term}><div className="learning-actions"><h3>{items[0]?.termName??'未匹配学期'}（{items.length} 门）</h3><button className="primary-button" disabled={!!disabled} onClick={()=>void download(items)}>下载本学期</button></div><div className="learning-courses">{items.map(c=><div className="learning-course-row" key={c.id}><span>{c.name}</span><button className="secondary-button" disabled={!!disabled} onClick={()=>void download([c])} aria-label={`下载${c.name}`}>下载</button></div>)}</div></section>)}
 </div>;
}
