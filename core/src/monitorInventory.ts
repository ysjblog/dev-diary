import { openBackgroundDb } from './db/index.js';
import { resolveRuntimeConfig } from './runtimeConfig.js';
import { resolveCanonicalActivityDataRoots } from './services/agentDetection.js';
import { getSettings } from './services/settings.js';
import { activateResumeInventory } from './services/codexResumeInventory.js';
try {
 const token=process.argv[2];if(process.argv.length!==3||!token||!/^[a-f0-9]{32}$/.test(token))throw new Error('invalid_arguments');
 const runtime=resolveRuntimeConfig(),db=openBackgroundDb(runtime.dbPath);
 try {
  const agent=getSettings(db,{activeDbPath:runtime.dbPath,projectRoots:runtime.projectRoots}).agents.find(item=>item.id==='codex-cli');
  if(!agent)throw new Error('inventory_unavailable');
  activateResumeInventory(db,resolveCanonicalActivityDataRoots('codex-cli',agent.sources),token,Date.now());
 } finally {db.close();}
} catch {process.stderr.write('resume_inventory_unavailable\n');process.exitCode=1;}
