import { describe, expect, it } from 'vitest';
import { findUnresolvedPreRegistrationQuota } from '../src/services/codexPreRegistrationEvidence.js';

const line = (value: object) => `${JSON.stringify(value)}\n`;
const quota = line({type:'event_msg',timestamp:'2026-09-09T00:00:00.000Z',payload:{type:'task_complete',error:{codex_error_info:'usage_limit_exceeded',message:"You've hit your usage limit. Upgrade or try again at 9:30 AM."}}});
const started = line({type:'event_msg',timestamp:'2026-09-09T00:00:01.000Z',payload:{type:'task_started'}});
const user = line({type:'response_item',payload:{type:'message',role:'user',content:[]}});
const inspect = (tail: string) => findUnresolvedPreRegistrationQuota(Buffer.from(tail), 'Asia/Taipei');

describe('pre-registration quota evidence', () => {
  it('recognizes a complete strict quota failure without later activity', () => {
    expect(inspect(quota)).toMatchObject({kind:'candidate'});
  });
  it.each([started,user,line({type:'event_msg',payload:{type:'task_complete'}}),'{"type":"event_msg"',line({type:'unknown'})])('rejects later or ambiguous activity %#', suffix => {
    expect(inspect(quota + suffix)).toMatchObject({kind:'unknown'});
  });
  it('does not accept an ordinary message containing quota text', () => {
    expect(inspect(line({type:'response_item',payload:{type:'message',role:'user',content:"You've hit your usage limit."}}))).toMatchObject({kind:'none'});
  });
  it('does not turn an incomplete quota record into evidence', () => {
    expect(inspect(quota.slice(0,-1))).toMatchObject({kind:'unknown'});
  });
  it('recognizes a newer quota failure after an earlier failure was superseded', () => {
    expect(inspect(quota + started + quota)).toMatchObject({kind:'candidate'});
  });
  it('allows same-turn command completion but not user-message completion', () => {
    const turn='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const q=JSON.parse(quota);q.payload.turn_id=turn;
    const bookkeeping=line({type:'event_msg',payload:{type:'item_completed',turn_id:turn,item:{type:'CommandExecution'}}});
    const message=line({type:'event_msg',payload:{type:'item_completed',turn_id:turn,item:{type:'UserMessage'}}});
    expect(inspect(line(q)+bookkeeping)).toMatchObject({kind:'candidate'});
    expect(inspect(line(q)+message)).toMatchObject({kind:'unknown'});
    expect(inspect(line(q)+line({type:'event_msg',payload:{type:'item_completed',turn_id:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',item:{type:'CommandExecution'}}}))).toMatchObject({kind:'unknown'});
  });
  it('allows a complete thread settings bookkeeping record',()=>{
    expect(inspect(quota+line({type:'event_msg',payload:{type:'thread_settings_applied',thread_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',thread_settings:{}}}))).toMatchObject({kind:'candidate'});
    expect(inspect(quota+line({type:'event_msg',payload:{type:'thread_settings_applied'}}))).toMatchObject({kind:'unknown'});
  });
});
