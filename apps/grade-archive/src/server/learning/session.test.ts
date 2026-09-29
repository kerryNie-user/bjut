import { expect,it } from 'vitest';
import { LearningSession,encryptLogin } from './session.js';
it('uses the official AES field encoding',()=>{expect(Buffer.from(encryptLogin('example'),'base64')).toHaveLength(16);expect(encryptLogin('example')).not.toBe('example');});
it('scopes cookies to their host and refuses unrelated redirect targets',async()=>{
 const cookies:string[]=[];
 const session=new LearningSession(async(input,init)=>{
  const url=String(input);cookies.push(new Headers(init?.headers).get('cookie')??'');
  if(url.endsWith('/start'))return new Response(null,{status:302,headers:{location:'https://i.chaoxing.com/next','set-cookie':'private=secret; Path=/; Secure'}});
  return new Response('ok');
 });
 await session.request('https://passport2.chaoxing.com/start');
 expect(cookies).toEqual(['','']);
 const unsafe=new LearningSession(async()=>new Response(null,{status:302,headers:{location:'https://example.test/'}}));
 await expect(unsafe.request('https://passport2.chaoxing.com/start')).rejects.toThrow('未支持');
});
it('allows the observed file CDN only for downloads and never forwards login credentials',async()=>{
 const calls:{url:string;cookie:string;authorization:string|null;referer:string|null}[]=[];
 const session=new LearningSession(async(input,init)=>{
  const url=String(input);const headers=new Headers(init?.headers);calls.push({url,cookie:headers.get('cookie')??'',authorization:headers.get('authorization'),referer:headers.get('referer')});
  if(url.endsWith('/login'))return new Response('ok',{headers:{'set-cookie':'session=secret; Domain=chaoxing.com; Path=/; Secure'}});
  if(url.includes('chaoxing.com/download'))return new Response(null,{status:302,headers:{location:'https://d0.cldisk.com/file.pptx'}});
  return new Response('file');
 });
 await session.request('https://passport2.chaoxing.com/login');
 await expect(session.request('https://mooc1.chaoxing.com/download')).rejects.toThrow('未支持');
 await session.request('https://mooc1.chaoxing.com/download',{headers:{authorization:'secret'}},true);
 expect(calls.at(-1)).toEqual({url:'https://d0.cldisk.com/file.pptx',cookie:'',authorization:null,referer:'https://mooc1.chaoxing.com/'});
 for(const location of ['https://d0.cldisk.com.evil.test/file','http://d0.cldisk.com/file','https://d0.cldisk.com:8443/file']){
  const unsafe=new LearningSession(async()=>new Response(null,{status:302,headers:{location}}));
  await expect(unsafe.request('https://mooc1.chaoxing.com/download',{},true)).rejects.toThrow('未支持');
 }
});
