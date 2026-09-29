import { it,expect } from 'vitest';
import { mkdtemp,rm,stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LearningCredentialFile } from './credentials.js';
it('persists credentials across instances and restricts file permissions',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'bjut-credentials-'));
 try{const store=new LearningCredentialFile(directory);expect(await store.read()).toBeNull();await store.save({phone:'13800000000',password:'test-only'});expect(await new LearningCredentialFile(directory).read()).toEqual({phone:'13800000000',password:'test-only'});if(process.platform!=='win32')expect((await stat(join(directory,'credentials.json'))).mode&0o777).toBe(0o600);await store.save({phone:'13900000000',password:'changed'});expect((await store.read())?.password).toBe('changed');}finally{await rm(directory,{recursive:true,force:true});}
});
