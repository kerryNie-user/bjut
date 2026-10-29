import {useEffect,useState} from 'react';
import {learningCall} from '../learning-api';
import '../learning.css';
interface Job {scannedCourses:number;totalCourses:number;state:string;phase:string;total:number;processed:number;downloaded:number;skipped:number;unavailable:number;course:string;file:string;errors:string[]}
export function LearningProgress(){
 const [job,setJob]=useState<Job|null>(null);const [hidden,setHidden]=useState(false);
 useEffect(()=>{let alive=true;let timer:ReturnType<typeof setTimeout>;const poll=async()=>{try{const result=await learningCall('');if(alive){setJob(result.job);if(result.job.state==='running')setHidden(false);}}catch{}finally{if(alive)timer=setTimeout(poll,1000);}};void poll();return()=>{alive=false;clearTimeout(timer);};},[]);
 if(!job||job.state==='idle'||hidden)return null;
 const running=job.state==='running';const title=job.phase==='checked'?'资料检查完成':running?({connecting:'正在连接学习通',scanning:'正在递归统计资料',downloading:'正在下载资料'}[job.phase]??'正在处理'):({completed:'下载完成',partial:'部分完成',cancelled:'已取消',failed:'下载失败'}[job.state]??job.state);
 return <div className="download-status" role="status" aria-label="学习通下载进度" title={[job.course,job.file,...job.errors].filter(Boolean).join(' · ')}><span className={running?'status-dot working':'status-dot'}/><span>{title} · {job.phase==='scanning'?job.scannedCourses:job.processed}/{job.phase==='scanning'?job.totalCourses:job.total}</span>{running&&<progress aria-label={job.phase==='scanning'?'课程查找进度':'文件下载进度'} max={Math.max(job.phase==='scanning'?job.totalCourses:job.total,1)} value={job.phase==='scanning'?job.scannedCourses:job.processed}/>}<button aria-label={running?'取消下载':'关闭下载进度'} onClick={()=>running?void learningCall('/cancel',{}):setHidden(true)}>{running?'取消':'×'}</button></div>;
}
