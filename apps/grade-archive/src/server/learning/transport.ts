import { setTimeout as delay } from 'node:timers/promises';
export class LearningNetworkError extends Error {
 constructor(readonly retryable:boolean,host:string,code:string){
  const reason=/CERT|TLS|SSL/.test(code)?'证书校验失败':/ENOTFOUND|EAI_AGAIN/.test(code)?'域名解析失败':/TIMEOUT|ETIMEDOUT/.test(code)?'连接超时':'网络连接中断';
  super(`学习通${reason}（${host}，${code}）${retryable?'，请稍后重试':''}`);
 }
}
function networkError(error:unknown,host:string){
 const e=error as {name?:string;cause?:{code?:string};code?:string};
 const raw=e?.cause?.code??e?.code??(e?.name==='TimeoutError'?'ETIMEDOUT':'FETCH_FAILED');
 const code=/^[A-Z0-9_]+$/.test(raw)?raw:'FETCH_FAILED';
 return new LearningNetworkError(!/CERT|TLS|SSL/.test(code),host,code);
}
export async function requestWithRecovery(fetchImpl:typeof fetch,url:URL,init:RequestInit,wait:(ms:number,signal?:AbortSignal|null)=>Promise<unknown>=(ms,signal)=>delay(ms,undefined,signal?{signal}:{})){
 const safe=['GET','HEAD'].includes((init.method??'GET').toUpperCase());
 for(let attempt=0;;attempt++){
  init.signal?.throwIfAborted();
  try{return await fetchImpl(url,init);}
  catch(error){
   if(init.signal?.aborted)throw error;
   const failure=networkError(error,url.hostname);
   if(!safe||!failure.retryable||attempt>=2)throw failure;
   await wait(500*2**attempt,init.signal);
  }
 }
}
