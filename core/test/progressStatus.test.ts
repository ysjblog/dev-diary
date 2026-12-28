import { describe, expect, it } from 'vitest';
import { calculateProgressStatus, displayedProgressStatus } from '../src/services/progressStatus.js';

const turn = { finished: true, ended_at: '2026-12-01T12:00:00Z', reply_text: 'Finished', branch: 'main', edit_state: 'known', code_edited_at: '2026-12-01T10:00:00Z', test_runs: [{ command_hash: 'a', outcome: 'passed', ended_at: '2026-12-01T11:00:00Z' }] };
const facts = () => ({ turns: [turn], commits: [{ certainty: 'certain', committed_at: '2026-12-01T11:30:00Z' }], grouping: 'provider', claims: [], tasks: { ticked: 1, unticked: 0 } });
describe('progress evidence status', () => {
  it('requires all evidence to mark done', () => { expect(calculateProgressStatus(facts()).status).toBe('done'); });
  it('does not clear a failed command with a different passing command', () => {
    const f = facts(); f.turns = [{ ...turn, test_runs: [{ command_hash: 'b', outcome: 'failed', ended_at: '2026-12-01T10:30:00Z' }, ...turn.test_runs] }];
    expect(calculateProgressStatus(f)).toMatchObject({ status: 'needs_confirmation', missing: expect.arrayContaining(['failed_test_not_rerun']) });
  });
  it('only accepts claims quoted in the latest reply', () => {
    const f = { ...facts(), commits: [], claims: [{ kind: 'finished', quote: 'Invented' }] };
    expect(calculateProgressStatus(f).status).toBe('in_progress');
    f.claims[0]!.quote = 'Finished'; expect(calculateProgressStatus(f).status).toBe('needs_confirmation');
  });
  it('keeps rejection until a later finished turn and caps its status', () => {
    const item = { user_status: 'in_progress', auto_status: 'done', rejected_at: '2026-12-01', latest_finished_at: '2026-12-02' };
    expect(displayedProgressStatus(item)).toBe('needs_confirmation');
    expect(displayedProgressStatus({ ...item, latest_finished_at: null })).toBe('in_progress');
  });
});

describe('status rule boundaries', () => {
  it('blocks unknown edits, late edits, provisional grouping and unticked tasks', () => {
    const f = { ...facts(), grouping: 'provisional', tasks: { ticked: 0, unticked: 1 } };
    f.turns = [{ ...turn, edit_state: 'unknown', code_edited_at: '2026-12-01T11:45:00Z' }];
    expect(calculateProgressStatus(f)).toMatchObject({ status: 'needs_confirmation', missing: expect.arrayContaining(['edit_records_unknown', 'code_changed_after_commit', 'not_yet_grouped', 'openspec_tasks_unticked']) });
  });
  it('requires the same known branch and command for a rerun', () => {
    const failed = { ...turn, branch: 'work', test_runs: [{ command_hash: 'a', outcome: 'failed', ended_at: '2026-12-01T10:30:00Z' }] };
    expect(calculateProgressStatus({ ...facts(), turns: [failed, turn] }).missing).toContain('failed_test_not_rerun');
    expect(calculateProgressStatus({ ...facts(), turns: [{ ...failed, branch: 'main' }, turn] }).status).toBe('done');
    expect(calculateProgressStatus({ ...facts(), turns: [{ ...failed, branch: null }, turn] }).missing).toContain('failed_test_not_rerun');
  });
  it('keeps an unidentified failure and never counts unknown passing commands', () => {
    const bad = { ...turn, test_runs: [{ command_hash: null, outcome: 'failed', ended_at: '2026-12-01T10:30:00Z' }, ...turn.test_runs] };
    expect(calculateProgressStatus({ ...facts(), turns: [bad] }).missing).toContain('failed_test_not_rerun');
    // A pass without a hash proves nothing, but a commit after the last edit no longer needs a pass.
    expect(calculateProgressStatus({ ...facts(), turns: [{ ...turn, test_runs: [{ ...turn.test_runs[0]!, command_hash: null }] }] }).status).toBe('done');
  });
  it('recognises not started only without any work evidence', () => {
    const blank = { ...turn, code_edited_at: null, test_runs: [] };
    expect(calculateProgressStatus({ ...facts(), turns: [blank], commits: [], tasks: { ticked: 0, unticked: 1 } }).status).toBe('not_started');
    expect(calculateProgressStatus({ ...facts(), turns: [turn], commits: [], tasks: { ticked: 0, unticked: 1 } }).status).toBe('in_progress');
  });
  it('verified remaining work prevents completion', () => {
    const f = { ...facts(), turns: [{ ...turn, reply_text: 'Finished but work remains' }], claims: [{ kind: 'remaining', quote: 'work remains' }] };
    expect(calculateProgressStatus(f)).toMatchObject({ status: 'needs_confirmation', missing: expect.arrayContaining(['work_remains']) });
  });
});

it('does not mark done after an unrecognised command possibly changed code after the commit', () => {
  const f = facts(); f.turns = [{ ...turn, edit_state: 'possible', code_edited_at: '2026-12-01T11:45:00Z' }];
  expect(calculateProgressStatus(f)).toMatchObject({ status: 'needs_confirmation', missing: expect.arrayContaining(['code_changed_after_commit']) });
  // Before the commit, the same guess no longer matters: tests are not required.
  f.turns = [{ ...turn, edit_state: 'possible', code_edited_at: '2026-12-01T11:15:00Z' }];
  expect(calculateProgressStatus(f).status).toBe('done');
});

describe('commit first', () => {
  it('marks a committed item done without any test run', () => {
    expect(calculateProgressStatus({ ...facts(), turns: [{ ...turn, test_runs: [] }] })).toMatchObject({ status: 'done', missing: [] });
  });
  it('still blocks on a failed test that was never rerun', () => {
    const f = { ...facts(), turns: [{ ...turn, test_runs: [{ command_hash: 'a', outcome: 'failed', ended_at: '2026-12-01T11:00:00Z' }] }] };
    expect(calculateProgressStatus(f)).toMatchObject({ status: 'needs_confirmation', missing: ['failed_test_not_rerun'] });
  });
  it('never reports the old test codes', () => {
    const f = { ...facts(), commits: [], turns: [{ ...turn, test_runs: [] }] };
    expect(calculateProgressStatus(f).missing).not.toEqual(expect.arrayContaining(['no_passing_test']));
    expect(calculateProgressStatus({ ...facts(), turns: [{ ...turn, code_edited_at: '2026-12-01T13:00:00Z' }] }).missing).toEqual(['code_changed_after_commit']);
  });
});

describe('a commit linked through files', () => {
  const linked = (extra: object = {}) => ({ ...facts(), commits: [], file_linked: true, turns: [{ ...turn, code_edited_known_at: turn.code_edited_at, test_runs: [] }], ...extra });
  it('counts as the certain commit for done and needs confirmation', () => {
    expect(calculateProgressStatus(linked())).toMatchObject({ status: 'done', missing: [] });
    expect(calculateProgressStatus(linked({ grouping: 'provisional' })).status).toBe('needs_confirmation');
    expect(calculateProgressStatus(linked({ file_linked: false })).missing).toEqual(['no_certain_commit', 'code_changed_after_commit']);
  });
  it('is blocked by a guessed edit that no direct commit and clean tree clears', () => {
    const guess = { ...turn, test_runs: [], edit_state: 'possible', code_edited_known_at: '2026-12-01T10:00:00Z', code_edited_at: '2026-12-01T10:30:00Z' };
    expect(calculateProgressStatus(linked({ turns: [guess], tree_clean_at: '2026-12-01T12:00:00Z' })).missing).toEqual(expect.arrayContaining(['no_certain_commit', 'code_changed_after_commit']));
    // A direct commit before the guess plus a clean tree clears it; the file link covers the known edit.
    const direct = [{ certainty: 'certain', committed_at: '2026-12-01T10:15:00Z' }];
    expect(calculateProgressStatus(linked({ turns: [guess], commits: direct, tree_clean_at: '2026-12-01T12:00:00Z' })).status).toBe('done');
    expect(calculateProgressStatus(linked({ turns: [guess], commits: direct, tree_clean_at: null })).missing).toContain('code_changed_after_commit');
  });
  it('is blocked by a guess made before a known edit in the same turn', () => {
    // Shell edit at 10:00, then a file-tool edit at 10:30: both times are equal, but the guess still counts.
    const early = { ...turn, test_runs: [], edit_state: 'possible', code_edited_known_at: '2026-12-01T10:30:00Z', code_edited_at: '2026-12-01T10:30:00Z' };
    expect(calculateProgressStatus(linked({ turns: [early] }))).toMatchObject({ status: 'in_progress', file_linked: false });
    expect(calculateProgressStatus(linked({ turns: [early], commits: [{ certainty: 'certain', committed_at: '2026-12-01T11:00:00Z' }], tree_clean_at: '2026-12-01T12:00:00Z' })).status).toBe('done');
  });
});

it('binds claims to the latest turn and distinguishes a report from proof', () => {
  const base = { ...facts(), turns:[{...turn,id:2}], commits:[] };
  const claim = {kind:'finished',quote:'Finished',turn_id:2};
  expect(calculateProgressStatus({...base,claims:[{...claim,turn_id:1}]}).status).toBe('in_progress');
  const reported = {...base,claims:[claim]};
  expect(calculateProgressStatus(reported)).toMatchObject({status:'needs_confirmation', reported:true});
  for (const f of [{...reported,grouping:'provisional'}, {...reported,tasks:{ticked:0,unticked:1}},
    {...reported,claims:[claim,{...claim,kind:'remaining'}]}, {...reported,turns:[{...turn,id:2,test_runs:[{...turn.test_runs[0]!,outcome:'failed'}]}]}])
    expect(calculateProgressStatus(f).reported).toBe(false);
});

it('compares instants, not timezone text, when matching a retry across sessions',()=>{
  const failed={...turn, test_runs:[{command_hash:'a',outcome:'failed',ended_at:'2026-12-01T18:30:00+08:00'}]};
  expect(calculateProgressStatus({...facts(),turns:[failed,turn]}).status).toBe('done');
  const earlier={...turn,test_runs:[{...turn.test_runs[0]!,ended_at:'2026-12-01T19:00:00+09:00'}]};
  expect(calculateProgressStatus({...facts(),turns:[failed,earlier]}).missing).toContain('failed_test_not_rerun');
});

describe('a clean working tree after a certain commit', () => {
  const guess = { ...turn, edit_state: 'possible', code_edited_at: '2026-12-01T11:45:00Z', code_edited_known_at: '2026-12-01T10:00:00Z' };
  const late = () => ({ ...facts(), turns: [guess] });
  it('keeps a guessed edit after the commit against the card when the tree state is unknown or dirty', () => {
    expect(calculateProgressStatus(late())).toMatchObject({ status: 'needs_confirmation', missing: expect.arrayContaining(['code_changed_after_commit']) });
    expect(calculateProgressStatus({ ...late(), tree_clean_at: null }).missing).toContain('code_changed_after_commit');
  });
  it('ignores a guessed edit that happened before a clean tree was observed', () => {
    expect(calculateProgressStatus({ ...late(), tree_clean_at: '2026-12-01T12:30:00Z' })).toMatchObject({ status: 'done', missing: [] });
  });
  it('does not trust a clean tree observed before the guessed edit', () => {
    expect(calculateProgressStatus({ ...late(), tree_clean_at: '2026-12-01T11:00:00Z' }).missing).toContain('code_changed_after_commit');
  });
  it('needs a certain commit, and never clears an edit made by a file tool', () => {
    expect(calculateProgressStatus({ ...late(), commits: [], tree_clean_at: '2026-12-01T12:30:00Z' }).missing).toEqual(expect.arrayContaining(['no_certain_commit', 'code_changed_after_commit']));
    const certain = { ...guess, edit_state: 'known', code_edited_known_at: guess.code_edited_at };
    expect(calculateProgressStatus({ ...facts(), turns: [certain], tree_clean_at: '2026-12-01T12:30:00Z' }).missing).toEqual(['code_changed_after_commit']);
  });
  it('falls back to the certain edit time when the guess is cleared', () => {
    const f = { ...late(), turns: [{ ...guess, code_edited_known_at: '2026-12-01T11:40:00Z' }], tree_clean_at: '2026-12-01T12:30:00Z' };
    expect(calculateProgressStatus(f).missing).toEqual(expect.arrayContaining(['code_changed_after_commit']));
  });
});

describe('a full passing run clears earlier failures it covers', () => {
  const at = (time: string) => `2026-12-01T${time}:00Z`;
  const failed = { command_hash: 'narrow', covered_by: ['all'], covers: [], outcome: 'failed', ended_at: at('10:30'), run_branch: 'main' };
  const full = { run_branch: 'main', command_hash: 'full', covered_by: ['all'], covers: ['all'], outcome: 'passed', ended_at: at('11:00') };
  const status = (runs: object[], extra: object = {}) => calculateProgressStatus({ ...facts(), turns: [{ ...turn, test_runs: runs as typeof turn.test_runs }], ...extra });
  it('accepts it within the card', () => {
    expect(status([failed, full]).status).toBe('done');
    expect(status([{ ...failed, outcome: 'inconclusive', command_hash: null }, full]).status).toBe('done');
  });
  it('needs the full run to pass, later, and to cover the failure', () => {
    for (const runs of [[{ ...failed, covered_by: ['other'] }, full], [{ ...failed, covered_by: undefined }, full], [failed, { ...full, covers: [] }],
      [{ ...failed, ended_at: at('11:00') }, full], [{ ...failed, ended_at: null }, full], [full, { ...failed, ended_at: at('11:10') }]])
      expect(status(runs).missing).toContain('failed_test_not_rerun');
  });
  it('accepts a later full run from another conversation of the project on the same branch', () => {
    const own = { ...full, command_hash: 'other', covers: [] };
    const pass = { covers: ['all'], branch: 'main', ended_at: at('13:00') };
    expect(status([failed, own], { full_passes: [pass] }).status).toBe('done');
    for (const p of [{ ...pass, branch: 'work' }, { ...pass, branch: null }, { ...pass, ended_at: at('10:00') }, { ...pass, covers: ['x'] }])
      expect(status([failed, own], { full_passes: [p] }).missing).toContain('failed_test_not_rerun');
    // A detached checkout has no branch name, so two of them may hold different code.
    expect(status([{ ...failed, run_branch: 'HEAD' }, own], { full_passes: [{ ...pass, branch: 'HEAD' }] }).missing).toContain('failed_test_not_rerun');
    // Both turns began on main; the failing run itself was on another branch, or on an unknown one.
    for (const run_branch of ['fix/a', null, undefined]) expect(status([{ ...failed, run_branch }, own], { full_passes: [pass] }).missing).toContain('failed_test_not_rerun');
    // It clears the failure; the card needs no passing test of its own beside its commit.
    expect(status([failed], { full_passes: [pass] }).status).toBe('done');
  });
});

describe('unclear records are reminders, not blocks', () => {
  const run = (outcome: string, time: string, command_hash = 'a') => ({ command_hash, outcome, ended_at: `2026-12-01T${time}:00Z` });
  const status = (runs: object[], extra: object = {}) => calculateProgressStatus({ ...facts(), turns: [{ ...turn, ...extra, test_runs: runs as typeof turn.test_runs }] });
  it('finishes a committed item and still names the unclear test result', () => {
    expect(status([run('inconclusive', '11:00')])).toMatchObject({ status: 'done', missing: ['test_result_unclear'] });
    expect(status([run('inconclusive', '10:30'), run('passed', '11:00')])).toMatchObject({ status: 'done', missing: [] });
  });
  it('finishes a committed item and still names incomplete edit records', () => {
    expect(status([], { edit_state: 'unknown', code_edited_at: null })).toMatchObject({ status: 'done', missing: ['edit_records_unknown'] });
    expect(status([], { edit_state: 'possible', code_edited_at: null })).toMatchObject({ status: 'done', missing: ['edit_records_unknown'] });
  });
  it('keeps blocking on a failure, whatever order the unclear run comes in', () => {
    for (const runs of [[run('failed', '10:30'), run('inconclusive', '11:00')], [run('inconclusive', '10:30', 'b'), run('failed', '11:00')]])
      expect(status(runs)).toMatchObject({ status: 'needs_confirmation', missing: ['failed_test_not_rerun', 'test_result_unclear'] });
  });
  it('does not let a reminder hide another block', () => {
    const f = { ...facts(), turns: [{ ...turn, edit_state: 'unknown', test_runs: [run('inconclusive', '11:00')] }] };
    expect(calculateProgressStatus({ ...f, commits: [] }).status).not.toBe('done');
    expect(calculateProgressStatus({ ...f, tasks: { ticked: 1, unticked: 1 } }).status).toBe('needs_confirmation');
    expect(calculateProgressStatus({ ...f, grouping: 'provisional' }).status).toBe('needs_confirmation');
  });
});
