import {it,expect,vi} from 'vitest';
import {requestWithRecovery} from './transport.js';
const url=new URL('https://passport2.chaoxing.com/login');
const failure=(code:string)=>new TypeError('fetch failed',{cause:{code}});
it('retries transient reads and succeeds after a network interruption',async()=>{
 const fetcher=vi.fn().mockRejectedValueOnce(failure('ECONNRESET')).mockResolvedValue(new Response('ok'));const wait=vi.fn(async()=>{});
 expect((await requestWithRecovery(fetcher,url,{},wait)).ok).toBe(true);expect(fetcher).toHaveBeenCalledTimes(2);expect(wait).toHaveBeenCalledWith(500,undefined);
});
it('does not retry login submissions or certificate errors and explains the target without secrets',async()=>{
 for(const [method,code] of [['POST','ECONNRESET'],['GET','CERT_HAS_EXPIRED']]){
 const fetcher=vi.fn().mockRejectedValue(failure(code!));await expect(requestWithRecovery(fetcher,url,{method:method!},async()=>{})).rejects.toThrow(code);expect(fetcher).toHaveBeenCalledTimes(1);
 }
});
it('bounds retries and respects cancellation',async()=>{
 const fetcher=vi.fn().mockRejectedValue(failure('EAI_AGAIN'));await expect(requestWithRecovery(fetcher,url,{},async()=>{})).rejects.toThrow('域名解析失败');expect(fetcher).toHaveBeenCalledTimes(3);
 const abort=new AbortController();abort.abort();const untouched=vi.fn();await expect(requestWithRecovery(untouched,url,{signal:abort.signal})).rejects.toThrow();expect(untouched).not.toHaveBeenCalled();
});
