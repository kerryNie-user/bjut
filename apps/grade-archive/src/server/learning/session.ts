import { requestWithRecovery } from './transport.js';
import { createCipheriv } from 'node:crypto';
import { load } from 'cheerio';
import { trustedUrl } from './parser.js';
import type { LearningJobControl } from './job-control.js';
interface Cookie { name:string; value:string; domain:string; path:string; hostOnly:boolean; expires:number; }
export function encryptLogin(value:string) {
 const key=Buffer.from('u2oh6Vu^HWe4_AES');
 const cipher=createCipheriv('aes-128-cbc',key,key);
 return Buffer.concat([cipher.update(value,'utf8'),cipher.final()]).toString('base64');
}
export class LearningSession {
 private cookies:Cookie[]=[];
 constructor(private fetchImpl:typeof fetch=fetch) {}
 async request(address:string,init:RequestInit={},download=false):Promise<Response> {
  const baseUrl = 'https://passport2.chaoxing.com';
  const targetUrl = new URL(address, baseUrl);
  const directDownload = download && targetUrl.origin === 'https://d0.cldisk.com' && !targetUrl.username && !targetUrl.password;
  let url = directDownload ? targetUrl : new URL(trustedUrl(address, baseUrl));
  let options = directDownload ? { method: 'GET', signal: init.signal ?? null, headers: { referer: 'https://mooc1.chaoxing.com/' } } : { ...init };
  for(let redirects=0;redirects<10;redirects++) {
   const headers=new Headers(options.headers);
   const cookies=this.cookies.filter(c=>c.expires>Date.now() && (c.hostOnly?url.hostname===c.domain:url.hostname===c.domain||url.hostname.endsWith(`.${c.domain}`)) && (url.pathname===c.path||url.pathname.startsWith(c.path.endsWith('/')?c.path:`${c.path}/`)));
   headers.set('cookie',cookies.map(c=>`${c.name}=${c.value}`).join('; '));
   const response=await requestWithRecovery(this.fetchImpl,url,{...options,headers,redirect:'manual',signal:options.signal?AbortSignal.any([options.signal,AbortSignal.timeout(120000)]):AbortSignal.timeout(30000)});
   for(const raw of response.headers.getSetCookie()) {
    const parts=raw.split(';');const pair=parts.shift()!;const index=pair.indexOf('=');if(index<1)continue;
    const attributes=new Map(parts.map(p=>{const i=p.indexOf('=');return [p.slice(0,i<0?undefined:i).trim().toLowerCase(),i<0?'':p.slice(i+1).trim()];}));
    const domain=(attributes.get('domain')??url.hostname).replace(/^\./,'').toLowerCase();
    if (!(url.hostname===domain||url.hostname.endsWith(`.${domain}`)) || !(domain==='chaoxing.com'||domain.endsWith('.chaoxing.com')))continue;
    const path=attributes.get('path')||url.pathname.slice(0,url.pathname.lastIndexOf('/')+1)||'/';
    const cookie:Cookie={name:pair.slice(0,index),value:pair.slice(index+1),domain,path,hostOnly:!attributes.has('domain'),expires:attributes.has('max-age')?Date.now()+Number(attributes.get('max-age'))*1000:attributes.has('expires')?Date.parse(attributes.get('expires')!):Infinity};
    this.cookies=this.cookies.filter(c=>!(c.name===cookie.name&&c.domain===domain&&c.path===path));this.cookies.push(cookie);
   }
   const location=response.headers.get('location');
   if(response.status>=300&&response.status<400&&location){await response.body?.cancel();const target=new URL(location,url.href);
    if(download && target.protocol==='https:' && target.hostname==='d0.cldisk.com' && !target.port && !target.username && !target.password){
     url=target;const cleanHeaders=new Headers(options.headers);cleanHeaders.delete('authorization');cleanHeaders.delete('cookie');cleanHeaders.set('referer',new URL(address).origin+'/');options={...options,method:'GET',body:null,headers:cleanHeaders};
    }else url=new URL(trustedUrl(location,url.href));if(response.status===303||([301,302].includes(response.status)&&options.method==='POST'))options={...options,method:'GET',body:null};continue;}
   return response;
  }
  throw new Error('学习通重定向次数过多');
 }
 async text(url:string,init?:RequestInit){const response=await this.request(url,init);if(!response.ok)throw new Error(`学习通请求失败（HTTP ${response.status}）`);return {html:await response.text(),url:response.url||url};}
 async login(phone:string,password:string,control?:LearningJobControl) {
  const run=<T>(operation:()=>Promise<T>)=>control?control.run(operation):operation();
  const signal=control?.signal??null;
  const base='https://passport2.chaoxing.com';
  const {html}=await run(()=>this.text(`${base}/login?newversion=true`,{signal}));
  const $=load(html);const body=new URLSearchParams();
  for(const key of ['fid','refer','t','forbidotherlogin','doubleFactorLogin','independentId','independentNameId'])body.set(key,$(`#${key}`).attr('value')??'');
  if(body.get('t')!=='true')throw new Error('学习通登录协议发生变化，请更新应用');
  body.set('uname',encryptLogin(phone));body.set('password',encryptLogin(password));body.set('validate','');
  const result=await run(async()=>{const response=await this.request(`${base}/fanyalogin`,{method:'POST',body,signal});return await response.json() as {status?:boolean;url?:string;containTwoFactorLogin?:boolean};});
  if(result.containTwoFactorLogin)throw new Error('学习通要求二次验证，请先在官方页面完成验证');
  if(result.status!==true||!result.url)throw new Error('学习通登录未成功，请检查账号密码或在官方页面完成验证码验证');
  await run(()=>this.text(trustedUrl(decodeURIComponent(result.url!),base),{signal}));
 }
}
