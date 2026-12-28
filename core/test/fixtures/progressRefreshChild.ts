import { openDb } from '../../src/db/index.js';
import { refreshProjectProgress } from '../../src/services/progressGrouping.js';

const db = openDb(process.argv[2]!);
const settings = () => ({ default_diary_agent: 'fake', agents: [], custom_agents: [{ id: 'fake', display_name: 'Local', enabled: true, provider_kind: 'ollama', ollama: { endpoint: 'http://127.0.0.1:11434', model: 'fixture' } }] }) as never;
const result = await refreshProjectProgress(db, 1, {
  loadSettings: settings, env: {},
  runProgressPrompt: async () => {
    process.send?.('entered');
    await new Promise<void>(resolve => process.once('message', () => resolve()));
    return { status: 'ok', agent_id: 'fake', text: JSON.stringify({ items: [], not_work: [1] }) };
  },
});
process.send?.(result);
db.close();
process.disconnect?.();
