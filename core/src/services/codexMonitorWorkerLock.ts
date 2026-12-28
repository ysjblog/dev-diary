import Database from 'better-sqlite3';
import {closeSync,constants,lstatSync,openSync} from 'node:fs';
import {join} from 'node:path';
/** Independent SQLite transaction: all current-version workers hold it for their lifetime. */
export function acquireWorkerLock(directory:string):{verify:()=>boolean;close:()=>void} {
 const dir=lstatSync(directory);
 if(!dir.isDirectory()||dir.isSymbolicLink())throw new Error('worker_lock_directory_invalid');
 const path=join(directory,'worker-exclusive.sqlite');
 try {const fd=openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);closeSync(fd);}
 catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
 const initial=lstatSync(path,{bigint:true});
 if(!initial.isFile()||initial.isSymbolicLink()||initial.nlink!==1n)throw new Error('worker_lock_file_invalid');
 const connection=new Database(path,{fileMustExist:true});let closed=false;
 const matches=()=>{const current=lstatSync(path,{bigint:true});return current.isFile()&&!current.isSymbolicLink()&&current.nlink===1n&&current.dev===initial.dev&&current.ino===initial.ino;};
 try {
  if(!matches())throw new Error('worker_lock_file_changed');
  connection.pragma('busy_timeout=1500');
  connection.exec('BEGIN EXCLUSIVE');
  if(connection.pragma('journal_mode',{simple:true})!=='delete')throw new Error('worker_lock_journal_invalid');
  if(!matches()||!connection.inTransaction)throw new Error('worker_lock_unavailable');
  return {verify:()=>{try{return !closed&&connection.inTransaction&&matches();}catch{return false;}},close:()=>{if(closed)return;closed=true;try{if(connection.inTransaction)connection.exec('ROLLBACK');}finally{connection.close();}}};
 }catch(error){connection.close();throw error;}
}
