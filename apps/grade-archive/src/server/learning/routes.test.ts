import Fastify from 'fastify';
import {it,expect,vi} from 'vitest';
const {events}=vi.hoisted(()=>({events:[] as string[]}));
vi.mock('./credentials.js',()=>({LearningCredentialFile:class{async read(){return {phone:'13800000000',password:'test'};}async save(){}}}));
vi.mock('./session.js',()=>({LearningSession:class{async login(){}}}));
vi.mock('./scanner.js',()=>({LearningScanner:class{async courses(){return [{id:'1',name:'A'},{id:'2',name:'B'}];}async *materials(c:{id:string;name:string}){events.push('scan'+c.id);yield {unavailable:[],items:[{id:c.id,courseId:c.id,courseName:c.name,name:'a.pdf',version:'1',url:'https://example.test'}]};}}}));
vi.mock('./downloads.js',()=>({DownloadStore:class{async download(item:{id:string}){events.push('download'+item.id);return {status:'downloaded'};}}}));
import {registerLearningRoutes} from './routes.js';
it('counts all courses before downloading and reports determinate progress',async()=>{
 const app=Fastify();registerLearningRoutes(app);await app.ready();
 for(let i=0;i<30;i++){const status=(await app.inject('/api/learning')).json();if(!status.busy)break;await new Promise(r=>setTimeout(r,5));}
 expect((await app.inject({method:'POST',url:'/api/learning/download',payload:{courseIds:['1','2']}})).statusCode).toBe(202);
 let job;for(let i=0;i<30;i++){job=(await app.inject('/api/learning')).json().job;if(job.state!=='running')break;await new Promise(r=>setTimeout(r,5));}
 expect(events).toEqual(['scan1','scan2','download1','download2']);expect(job).toMatchObject({state:'completed',total:2,processed:2,downloaded:2});await app.close();
});
