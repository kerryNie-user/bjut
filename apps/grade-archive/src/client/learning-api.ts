export async function learningCall(path:string,body?:unknown){
 const headers:Record<string,string>={};
 if(body!==undefined){const response=await fetch('/api/session');if(!response.ok)throw new Error('无法获取本地会话');const session=await response.json();headers['x-csrf-token']=session.csrfToken;headers['content-type']='application/json';}
 const response=await fetch(`/api/learning${path}`,body===undefined?{}:{method:'POST',headers,body:JSON.stringify(body)});
 const data=await response.json();if(!response.ok)throw new Error(data.message||'请求失败');return data;
}
