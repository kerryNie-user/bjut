import {useEffect,useState} from 'react';
import {learningCall} from '../learning-api';
import '../learning.css';
interface Job {state:string;phase:string;total:number;processed:number;downloaded:number;skipped:number;unavailable:number;course:string;file:string;errors:string[]}
export function LearningProgress(){
 const [job,setJob]=useState<Job|null>(null);const [hidden,setHidden]=useState(false);
 useEffect(()=>{let alive=true;let timer:ReturnType<typeof setTimeout>;const poll=async()=>{try{const result=await learningCall('');if(alive){setJob(result.job);if(result.job.state==='running')setHidden(false);}}catch{}finally{if(alive)timer=setTimeout(poll,1000);}};void poll();return()=>{alive=false;clearTimeout(timer);};},[]);
 if(!job||job.state==='idle'||hidden)return null;
 const running=job.state==='running';const title=running?({connecting:'正在连接学习通',scanning:'正在递归统计资料',downloading:'正在下载资料'}[job.phase]??'正在处理'):({completed:'下载完成',partial:'部分完成',cancelled:'已取消',failed:'下载失败'}[job.state]??job.state);
 return <aside className="learning-progress" role="status" aria-label="学习通下载进度"><div className="learning-actions"><strong>{title}</strong>{!running&&<button aria-label="关闭下载进度" onClick={()=>setHidden(true)}>×</button>}</div>
 <p>{job.phase==='scanning'?`已发现 ${job.total} 个文件`:`${job.processed} / ${job.total} 个文件`}</p>{job.phase==='downloading'&&<progress max={Math.max(job.total,1)} value={job.processed}/>}
 {running&&<p className="learning-current">{job.course}<br/>{job.file}</p>}<p>已下载 {job.downloaded} · 已跳过 {job.skipped}{job.unavailable>0?` · 不可下载 ${job.unavailable}`:''}</p>
 {job.errors.length>0&&<details><summary>{job.errors.length} 个问题</summary><ul>{job.errors.map((e,i)=><li key={i}>{e}</li>)}</ul></details>}{running&&<button className="secondary-button" onClick={()=>void learningCall('/cancel',{})}>取消</button>}</aside>;
}
