import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db/index.js';
import { decorateDailyHighlight, selectDiaryEvidence } from '../src/services/progressDiary.js';
import { seedDatabase } from '../src/db/seed.js';
import { consentFingerprint, describeProgressProvider, saveProgressConsent } from '../src/services/progressProviders.js';

describe('date-scoped diary evidence', () => {
  it('uses finished work turns crossing Taipei midnight and reports omitted content', () => {
    const db = openDb(':memory:');
    db.exec(`INSERT INTO projects(id,name,root_path,tracking_status,created_at) VALUES(1,'fixture','/fixture','active','2026-01-01');
      INSERT INTO sessions(id,project_id,agent_name,model,start_time,source_log_ref) VALUES(1,1,'fixture','m','2026-12-11T15:00:00Z','fixture');
      INSERT INTO progress_turns(id,session_id,turn_key,started_at,ended_at,request_text,reply_text,text_state,finished,edit_state,origin_key,is_work) VALUES
      (1,1,'a','2026-12-11T15:59:00Z','2026-12-11T16:01:00Z','crossing work','reply','ok',1,'unknown','a',1),
      (2,1,'b','2026-12-11T17:00:00Z','2026-12-11T18:00:00Z','not work','reply','ok',1,'unknown','b',0),
      (3,1,'c','2026-12-12T17:00:00Z','2026-12-12T18:00:00Z','next day','reply','ok',1,'unknown','c',1);`);
    const evidence = selectDiaryEvidence(db, [1], '2026-12-12', 6000);
    expect(JSON.stringify(evidence)).toContain('crossing work');
    expect(JSON.stringify(evidence)).not.toContain('not work');
    expect(JSON.stringify(evidence)).not.toContain('next day');
    expect(evidence.omitted).toBe(0);
    expect(JSON.stringify(selectDiaryEvidence(db, [1], '2026-12-13', 6000))).toContain('next day');
    expect(JSON.stringify(selectDiaryEvidence(db, [1], '2026-12-13', 6000))).not.toContain('crossing work');
    db.exec(`INSERT INTO progress_items(id,project_id,title,grouping,auto_status,created_at,updated_at) VALUES(1,1,'private item wording','provisional','in_progress','2026-12-12','2026-12-12');
      INSERT INTO progress_item_events(item_id,action,reason,created_at) VALUES(1,'reject','rejection evidence','2026-12-11T20:00:00Z');`);
    const withReason = selectDiaryEvidence(db, [1], '2026-12-12', 6000);
    expect(JSON.stringify(withReason)).toContain('rejection evidence');
    expect(JSON.stringify(withReason)).not.toContain('private item wording');
    db.prepare("UPDATE progress_turns SET request_text=? WHERE id=1").run('X'.repeat(10000));
    for (const limit of [4000, 6000]) {
      const bounded = selectDiaryEvidence(db, [1], '2026-12-12', limit);
      expect(JSON.stringify(bounded.items).length).toBeLessThanOrEqual(limit);
      expect(bounded.omitted).toBeGreaterThan(0);
      expect(bounded.items[0]?.rejection).toBe('rejection evidence');
    }
    db.close();
  });
});

describe('highlight consent decorator', () => {
  it('gates the highlight prompt on consent and falls back safely', async () => {
    const db = openDb(':memory:');
    seedDatabase(db, { today: '2026-12-12', days: 15, seed: 1337 });
    const session = db.prepare('SELECT id FROM sessions WHERE project_id=1 LIMIT 1').get() as { id: number };
    db.prepare(`INSERT INTO progress_turns(session_id,turn_key,started_at,ended_at,request_text,reply_text,text_state,finished,edit_state,origin_key,is_work) VALUES(?, 'gate', '2026-12-11T16:00:00Z', '2026-12-11T17:00:00Z', 'TURN_SENTINEL token=abc123456789', 'FINAL_REPLY', 'ok', 1, 'unknown', 'gate', 1)`).run(session.id);
    const settings = () => ({ default_diary_agent: 'custom-fake', agents: [], custom_agents: [{ id: 'custom-fake', display_name: 'Local', enabled: true, provider_kind: 'ollama', ollama: { endpoint: 'http://127.0.0.1:11434', model: 'fixture' } }], ai_prompts: {} }) as never;
    const provider = describeProgressProvider(settings(), {})!;
    const calls: string[] = []; const baseCalls: string[] = [];
    const base = async (prompt: string) => { baseCalls.push(prompt); return { markdown: 'base', agent_id: 'fallback' as const, fallback_report: null }; };
    const options = { loadSettings: settings, env: {}, runProgressPrompt: async (_db: typeof db, args: { prompt: string }) => { calls.push(args.prompt); return { status: 'ok' as const, text: 'gate', agent_id: 'custom-fake' }; } };
    const highlight = decorateDailyHighlight(db, base, [1], '2026-12-12', options)!;
    expect((await highlight('STRUCTURED_DATA: safe')).markdown).toBe('base');
    expect(calls).toHaveLength(0);
    saveProgressConsent(db, { enabled: true, agent_id: provider.agent_id, consent_fingerprint: consentFingerprint(provider) }, { loadSettings: settings, env: {} });
    expect((await highlight('STRUCTURED_DATA: safe')).markdown).toBe('gate');
    expect((await highlight('STRUCTURED_DATA: safe\n重試')).markdown).toBe('gate');
    for (const prompt of calls) { expect(prompt).toContain('TURN_SENTINEL'); expect(prompt).toContain('FINAL_REPLY'); expect(prompt).not.toContain('abc123456789'); expect(prompt).toContain('"omitted":0'); expect(prompt.length).toBeLessThanOrEqual(16000); }
    expect(baseCalls.join()).not.toContain('TURN_SENTINEL');
    const skipped = decorateDailyHighlight(db, base, [1], '2026-12-12', { ...options, runProgressPrompt: async () => ({ status: 'skipped' as const, reason: 'tool_call' }) })!;
    expect((await skipped('STRUCTURED_DATA: safe')).markdown).toBe('base');
    expect(baseCalls.at(-1)).not.toContain('TURN_SENTINEL');
    const failed = decorateDailyHighlight(db, base, [1], '2026-12-12', { ...options, runProgressPrompt: async () => { throw new Error('failed'); } })!;
    await expect(failed('STRUCTURED_DATA: safe')).rejects.toThrow('failed');
    saveProgressConsent(db, { enabled: false }, { loadSettings: settings, env: {} });
    const priorCalls = calls.length;
    await highlight('STRUCTURED_DATA: safe');
    expect(calls).toHaveLength(priorCalls);
    expect(baseCalls.at(-1)).not.toContain('TURN_SENTINEL');
    expect(decorateDailyHighlight(db, null, [1], '2026-12-12', options)).toBeNull();
    db.close();
  });
});
