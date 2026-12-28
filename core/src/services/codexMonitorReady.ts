import {createHash,randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {writeFileSync,renameSync} from 'node:fs';
import type {DB} from '../db/index.js';
import {readMonitorHandoverToken} from './codexMonitorHandoverSimple.js';
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
export function writeHandoverReadiness(db:DB,dir:string,dbPath:string,pid:number,start:string):boolean {
 const token=readMonitorHandoverToken(db);
 if(!token||!Number.isSafeInteger(pid)||pid<=0||!start)return false;
 const temporary=join(dir,`.codex-monitor-ready.${randomBytes(16).toString('hex')}.tmp`);
 writeFileSync(temporary,JSON.stringify({version:1,token,pid,start:hash(start),database:hash(dbPath)}),{flag:'wx',mode:0o600});
 renameSync(temporary,join(dir,'codex-monitor-ready.json'));return true;
}
