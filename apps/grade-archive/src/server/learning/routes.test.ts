import Fastify from 'fastify';
import {it,expect,vi} from 'vitest';
const {events,login}=vi.hoisted(()=>({events:[] as string[],login:vi.fn()}));
vi.mock('./credentials.js',()=>({LearningCredentialFile:class{async read(){return {phone:'13800000000',password:'test'};}async save(){}}}));
vi.mock('./session.js',()=>({LearningSession:class{login=login;}}));
vi.mock('./scanner.js',()=>({LearningScanner:class{async courses(){return [{id:'1',name:'A'},{id:'2',name:'B'}];}async *materials(c:{id:string;name:string}){events.push('scan'+c.id);yield {path:[],folders:[],unavailable:[],items:[{id:c.id,courseId:c.id,courseName:c.name,name:'a.pdf',version:'1',url:'https://example.test'}]};}}}));
vi.mock('./downloads.js',()=>({DownloadStore:class{async inspect(){return {state:"pending"};}async download(item:{id:string}){events.push('download'+item.id);return {status:'downloaded',path:'/tmp/a.pdf'};}}}));
import {registerLearningRoutes} from './routes.js';
it('counts all courses before downloading and reports determinate progress',async()=>{
 const app=Fastify();registerLearningRoutes(app);await app.ready();
 for(let i=0;i<30;i++){const status=(await app.inject('/api/learning')).json();if(!status.busy)break;await new Promise(r=>setTimeout(r,5));}
 expect((await app.inject({method:'POST',url:'/api/learning/download',payload:{courseIds:['1','2']}})).statusCode).toBe(202);
 let job;for(let i=0;i<30;i++){job=(await app.inject('/api/learning')).json().job;if(job.state!=='running')break;await new Promise(r=>setTimeout(r,5));}
 expect(events).toEqual(['scan1','scan2','download1','download2']);expect(job).toMatchObject({state:'completed',total:2,processed:2,downloaded:2});await app.close();
});

import {LearningNetworkError} from './transport.js';
it('recovers a startup network failure in the background without blocking status',async()=>{
 vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
 login.mockRejectedValueOnce(new LearningNetworkError(true,'passport2.chaoxing.com','ECONNRESET')).mockResolvedValue(undefined);
 const app=Fastify();
 try{
  registerLearningRoutes(app);await app.ready();
  await Promise.resolve();await Promise.resolve();
  const failed=(await app.inject('/api/learning')).json();
  expect(failed.busy).toBe(false);expect(failed.loggedIn).toBe(false);expect(failed.loginError).toContain('ECONNRESET');
  await vi.advanceTimersByTimeAsync(30000);
  const recovered=(await app.inject('/api/learning')).json();
  expect(recovered.loggedIn).toBe(true);expect(recovered.loginError).toBe('');
 }finally{await app.close();vi.useRealTimers();login.mockReset();}
});
