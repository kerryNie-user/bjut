import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { userDataDirectory } from '../platform/paths.js';
const schema=z.object({phone:z.string().regex(/^1\d{10}$/),password:z.string().min(1).max(256)});
export type LearningCredentials=z.infer<typeof schema>;
export class LearningCredentialFile {
 constructor(private directory=join(userDataDirectory('GradeArchive'),'learning')){}
 async read():Promise<LearningCredentials|null>{
  try{return schema.parse(JSON.parse(await readFile(join(this.directory,'credentials.json'),'utf8')));}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw new Error('学习通账号文件无法读取，请重新输入账号密码保存');}
 }
 async save(value:LearningCredentials){
  const credentials=schema.parse(value);
  await mkdir(this.directory,{recursive:true,mode:0o700});
  if(process.platform!=='win32')await chmod(this.directory,0o700);
  const temporary=join(this.directory,`.credentials-${randomUUID()}.tmp`);
  try{await writeFile(temporary,JSON.stringify(credentials),{mode:0o600,flag:'wx'});await rename(temporary,join(this.directory,'credentials.json'));}
  finally{await rm(temporary,{force:true});}
 }
}
