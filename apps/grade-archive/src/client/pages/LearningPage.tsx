import { Button } from '../components/ui/Button';
import { Download } from 'lucide-react';
import { useEffect, useState } from 'react';
import { learningCall as call } from '../learning-api';
import '../learning.css';
interface Course {id:string;name:string;termCode?:string|null;termName?:string}
interface Status {checks?:Record<string,{missing:number;downloaded:number;unavailable:number;failed:boolean}>;loggedIn:boolean;busy:boolean;loginError?:string;courses:Course[];job:{state:string}}
export function LearningPage(){
 const [status,setStatus]=useState<Status|null>(null);const [pending,setPending]=useState(false);const [error,setError]=useState('');
 useEffect(()=>{let alive=true;let timer:ReturnType<typeof setTimeout>;const update=async()=>{try{const next=await call('');if(alive)setStatus(next);}catch(e){if(alive)setError(e instanceof Error?e.message:'状态获取失败');}finally{if(alive)timer=setTimeout(update,1500);}};void update();return()=>{alive=false;clearTimeout(timer);};},[]);
 async function download(items:Course[],checkOnly=false){setPending(true);setError('');try{await call('/download',{courseIds:items.map(c=>c.id),...(checkOnly?{checkOnly:true}:{})});setStatus(await call(''));}catch(e){setError(e instanceof Error?e.message:'下载失败');}finally{setPending(false);}}
 const disabled=pending||status?.busy||status?.job.state==='running';const groups=new Map<string,Course[]>();
 for(const course of status?.courses??[]){const key=course.termCode??course.termName??'未匹配学期';groups.set(key,[...(groups.get(key)??[]),course]);}
 return <div className="learning-page"><header className="learning-summary"><Button disabled={!!disabled||!status?.loggedIn} onClick={()=>void download(status?.courses??[],true)}>一键检查缺失资料</Button><p className="muted">按课程保存文件夹结构，下载前递归统计资料，已下载的完整文件自动跳过。</p></header>{error&&<p className="error-banner" role="alert">{error}</p>}{!status?.loggedIn&&<p role="status">{status?.busy?'正在读取课程…':status?.loginError?'学习通暂未连接':'请在设置中配置学习通账号'}</p>}
 {[...groups.entries()].sort(([a],[b])=>b.localeCompare(a)).sort(([a],[b])=>Number(!/^\d/.test(a))-Number(!/^\d/.test(b))).map(([term,items])=><section className="panel" key={term}><div className="learning-actions"><h3>{items[0]?.termName??'未匹配学期'}（{items.length} 门）</h3><Button variant="primary" disabled={!!disabled} onClick={()=>void download(items)}><Download size={14}/>{items[0]?.termCode ? '下载本学期' : '下载此组'}</Button></div>{!items[0]?.termCode&&<p className="muted">暂未找到可靠的学期信息。课程创建时间与实际开课学期可能不同，暂保留在此组。</p>}<div className="learning-courses">{items.map(c=><div className="learning-course-row" key={c.id}><span>{c.name}</span><span className="course-check">{status?.checks?.[c.id] ? status.checks[c.id]!.failed ? '检查未完成，可重试' : `待下载 ${status.checks[c.id]!.missing} · 已下载 ${status.checks[c.id]!.downloaded}${status.checks[c.id]!.unavailable ? ` · 不可下载 ${status.checks[c.id]!.unavailable}` : ''}` : '尚未检查'}</span><Button disabled={!!disabled} onClick={()=>void download([c])} aria-label={`下载${c.name}`}><Download size={14}/>下载</Button></div>)}</div></section>)}
 </div>;
}
