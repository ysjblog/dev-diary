import {describe,it,expect} from 'vitest';
import {mkdtempSync,mkdirSync,renameSync,rmSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';
import {acquireLegacyLock} from '../src/backgroundRunner.js';
describe('legacy worker lock release',()=>{
 it('does not delete a replacement lock owned by another worker',()=>{
  const dir=mkdtempSync(join(tmpdir(),'devdiary-legacy-release-'));
  try {const release=acquireLegacyLock(dir);const path=join(dir,'background-runner.lock');renameSync(path,join(dir,'old.lock'));mkdirSync(path);writeFileSync(join(path,'pid'),'123');release();expect(existsSync(join(path,'pid'))).toBe(true);}finally{rmSync(dir,{recursive:true,force:true});}
 });
});
