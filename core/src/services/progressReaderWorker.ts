import { openDb } from '../db/index.js';
import { resolveCanonicalActivityDataRoots } from './agentDetection.js';
import { getSettings } from './settings.js';
import { runProgressReader } from './progressReader.js';

const dbPath = process.env.DEVDIARY_DB;
if (!dbPath || dbPath === ':memory:') process.exit(1);
try {
  const request = JSON.parse(process.argv[2] ?? '{}') as { budgetMs?: number };
  if (request.budgetMs !== undefined && (!Number.isFinite(request.budgetMs) || request.budgetMs < 0 || request.budgetMs > 600_000)) throw new Error();
  const db = openDb(dbPath);
  try {
    const settings = getSettings(db, { activeDbPath: dbPath, projectRoots: [] });
    const roots = (id: 'claude-code' | 'codex-cli') => {
      const agent = settings.agents.find(a => a.id === id);
      return agent ? resolveCanonicalActivityDataRoots(id, agent.sources) : [];
    };
    const result = await runProgressReader(db, { claudeRoots: roots('claude-code'), codexRoots: roots('codex-cli'), budgetMs: request.budgetMs });
    process.stdout.write(JSON.stringify(result));
  } finally { db.close(); }
} catch { process.stderr.write('progress_reader_failed'); process.exitCode = 1; }
