import { LearningNetworkError } from './transport.js';
import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { DownloadItem } from './downloads.js';
import { assignCourseTerms, type TermReference } from './terms.js';
import { userDataDirectory } from '../platform/paths.js';
import { LearningCredentialFile, type LearningCredentials } from './credentials.js';
import type { FastifyInstance } from 'fastify';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { LearningSession } from './session.js';
import { LearningScanner } from './scanner.js';
import { DownloadStore } from './downloads.js';
import type { LearningCourse } from './parser.js';
export function registerLearningRoutes(app:FastifyInstance, references:()=>{timetable:TermReference[];grades:TermReference[]}=()=>({timetable:[],grades:[]})){
 let session:LearningSession|null=null;let account='';let courses:LearningCourse[]=[];let busy=false;let controller:AbortController|null=null;
 let recoveryTimer:ReturnType<typeof setTimeout>|undefined;let recoveryAttempt=0;let closed=false;
 const credentialFile=new LearningCredentialFile();let saved=false;let loginError='';
 const connect=async(value:LearningCredentials,persist=false)=>{
  const next=new LearningSession();await next.login(value.phone,value.password);
  if(persist){await credentialFile.save(value);saved=true;}
  const list=await new LearningScanner(next).courses();session=next;account=value.phone;courses=list;loginError='';recoveryAttempt=0;clearTimeout(recoveryTimer);
 };
 const restore=async()=>{
  if(busy||closed||job.state==='running')return;
  clearTimeout(recoveryTimer);busy=true;
  try{const value=await credentialFile.read();saved=value!==null;if(value)await connect(value);}
  catch(error){loginError=error instanceof Error?error.message:'自动登录失败';
   if(error instanceof LearningNetworkError&&error.retryable&&!closed){const ms=Math.min(30000*2**recoveryAttempt++,300000);recoveryTimer=setTimeout(()=>{void restore();},ms);recoveryTimer.unref();}
  }finally{busy=false;}
 };
 const configPath=join(userDataDirectory('GradeArchive'),'learning','downloads.json');
 let root=join(homedir(),'Desktop','BJUT');
 app.addHook('onReady',async()=>{try{const config=JSON.parse(await readFile(configPath,'utf8'));if(typeof config.root==='string'&&isAbsolute(config.root))root=config.root;}catch{}void restore();});
 app.post('/api/learning/settings',async(req,reply)=>{const parsed=z.object({root:z.string().trim().min(1)}).safeParse(req.body);if(!parsed.success||!isAbsolute(parsed.data.root))return reply.code(400).send({message:'请输入完整的绝对路径'});if(job.state==='running')return reply.code(409).send({message:'请等待下载结束后再修改目录'});await mkdir(join(userDataDirectory('GradeArchive'),'learning'),{recursive:true});await writeFile(configPath+'.tmp',JSON.stringify(parsed.data),{mode:0o600});await rename(configPath+'.tmp',configPath);root=parsed.data.root;return {ok:true};});
 let job={state:'idle',phase:'idle',total:0,processed:0,downloaded:0,skipped:0,unavailable:0,course:'',file:'',errors:[] as string[]};
 app.get('/api/learning',async()=>({loggedIn:session!==null,busy,saved,phone:account,loginError,courses:assignCourseTerms(courses.map(({id,name})=>({id,name:name.replace(/\s*置顶\s*$/,'').trim()})),references().timetable,references().grades),root,job}));
 app.post('/api/learning/login',async(req,reply)=>{
  const parsed=z.object({phone:z.string().regex(/^1\d{10}$/),password:z.string().min(1).max(256)}).safeParse(req.body);
  if(!parsed.success)return reply.code(400).send({message:'请输入正确的手机号和密码'});
  if(busy||job.state==='running')return reply.code(409).send({message:'请等待当前操作完成'});
  busy=true;
  try{await connect(parsed.data,true);return {ok:true};}
  catch(error){return reply.code(400).send({message:error instanceof Error?error.message:'学习通登录失败'});}
  finally{busy=false;}
 });
 app.post('/api/learning/restore',async(_req,reply)=>{if(busy||job.state==='running')return reply.code(409).send({message:'请等待当前操作完成'});await restore();if(loginError)return reply.code(400).send({message:loginError});return {ok:true};});
 app.post('/api/learning/download',async(req,reply)=>{
  const parsed=z.object({courseIds:z.array(z.string()).min(1).max(1000)}).safeParse(req.body);

  if(!parsed.success)return reply.code(400).send({message:'请选择课程'});
  if(busy||job.state==='running')return reply.code(409).send({message:'已有操作正在进行'});
  const ids=new Set(parsed.data.courseIds);const selected=courses.filter(c=>ids.has(c.id));
  if(selected.length!==ids.size)return reply.code(400).send({message:'课程列表已变化，请重新登录'});
  controller=new AbortController();const signal=controller.signal;
  job={state:'running',phase:'connecting',total:0,processed:0,downloaded:0,skipped:0,unavailable:0,course:'',file:'',errors:[]};
  const run=async()=>{
   try{
    const value=await credentialFile.read();if(value)await connect(value);if(!session)throw new Error('请先在设置中保存学习通账号');
    signal.throwIfAborted();const active=session;const scanner=new LearningScanner(active);const store=new DownloadStore(root,account,join(userDataDirectory('GradeArchive'),'learning','receipts'));
    const items=new Map<string,DownloadItem>();job.phase='scanning';
    for(const course of selected){signal.throwIfAborted();job.course=course.name;
     try{for await(const page of scanner.materials(course,signal)){job.unavailable+=page.unavailable.length;for(const item of page.items)items.set(`${item.courseId}:${item.id}:${item.version}`,item);job.total=items.size;}}
     catch(error){if(signal.aborted)throw error;job.errors.push(`${course.name}：${error instanceof Error?error.message:'扫描失败'}`);}
    }
    job.phase='downloading';
    for(const item of items.values()){signal.throwIfAborted();job.course=item.courseName;job.file=item.name;
     try{const result=await store.download(item,url=>active.request(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(120000)])},true),signal);job[result.status==='skipped'?'skipped':'downloaded']++;}
     catch(error){if(signal.aborted)throw error;job.errors.push(`${item.courseName} / ${item.name}：${error instanceof Error?error.message:'下载失败'}`);}
     job.processed++;
    }
    job.state=job.errors.length?'partial':'completed';
   }catch(error){job.state=signal.aborted?'cancelled':'failed';if(!signal.aborted)job.errors.push(error instanceof Error?error.message:'下载失败');}
   finally{job.file='';}
  };
  void run();return reply.code(202).send({ok:true});
 });
 app.post('/api/learning/cancel',async()=>{controller?.abort();return {ok:true};});
 app.addHook('onClose',async()=>{closed=true;clearTimeout(recoveryTimer);controller?.abort();});
}
