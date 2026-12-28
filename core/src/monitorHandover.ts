import {openBackgroundDb} from './db/index.js';
import {resolveRuntimeConfig} from './runtimeConfig.js';
import {beginMonitorHandover,finishMonitorHandover,readMonitorHandoverToken} from './services/codexMonitorHandoverSimple.js';
try {
 const mode=process.argv[2];
 if((mode==='begin'||mode==='inspect')?process.argv.length!==3:mode==='finish'?process.argv.length!==4:true)throw new Error('invalid_arguments');
 const db=openBackgroundDb(resolveRuntimeConfig().dbPath);
 try {
  if(mode==='begin')process.stdout.write(beginMonitorHandover(db,Date.now())+'\n');
  else if(mode==='inspect'){const token=readMonitorHandoverToken(db);if(!token)throw new Error('invalid_fence');process.stdout.write(token+'\n');}
  else finishMonitorHandover(db,process.argv[3]!,Date.now());
 } finally {db.close();}
} catch {process.stderr.write('monitor_handover_failed\n');process.exitCode=1;}
