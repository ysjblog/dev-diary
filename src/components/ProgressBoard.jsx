import React from 'react';
import { boardLanes, projectBrief, projectPurpose, recentChange } from '../api/projectBrief.js';

function Card({ card }) {
  return <article className="work-card">
    <h5>{card.action || card.title}</h5>
    {card.gap && <p className="work-gap">{card.gap}</p>}
    {card.reminder && <p className="work-reminder">{card.reminder}</p>}
    <footer>
      <time>{card.activity.slice(0,10) || '日期未知'}</time>
      <span>{card.models.map(modelName).join('、') || '模型未知'}</span>
    </footer>
  </article>;
}

export default function ProgressBoard({ snapshot, lastActivity, offline, docs, commits, loading = false }) {
  if (loading) return <p role="status">載入專案進度中…</p>;
  const purpose = projectPurpose(docs);
  const { items: [focus], cards, notice, stale } = projectBrief(snapshot, lastActivity);
  const board = boardLanes(cards);
  const lanes = board.lanes.filter(lane => lane.count || ['active','done'].includes(lane.key));
  const focusLane = focus && lanes.find(lane => lane.cards.includes(focus) || lane.older.includes(focus));
  const change = !focus && recentChange(commits);
  return (
    <section className="project-brief" aria-label="專案進度">
      {purpose && <p className="brief-purpose">{purpose}</p>}
      {board.conclusion && <p className="brief-conclusion">{board.conclusion}</p>}
      {focus ? (
        <article className="brief-focus">
          <header><span>{stale || offline ? '上次紀錄' : '最近進度'}</span><span className="brief-state" data-tone={focusLane.key}>{focusLane.label}</span>
            {focus.activity && <time>{focus.activity.slice(0,10)}</time>}
          </header>
          <h3>{focus.title}</h3>
          {focus.done && <p>{focus.done}</p>}
          {focus.gap && <dl>
            <div><dt>{stale || offline ? '當時還差' : '還差什麼'}</dt><dd>{focus.gap.replace(/^還差：/,'')}</dd></div>
            {focus.next && !focus.gap.includes(focus.next) && <div><dt>{stale || offline ? '原訂計畫' : '下一步'}</dt><dd>{focus.next}</dd></div>}
          </dl>}
        </article>
      ) : change ? (
        <article className="brief-focus">
          <header>近期程式變更</header>
          <h3>{change}</h3>
          <p>尚無完整的開發進度紀錄。</p>
        </article>
      ) : <p className="brief-empty">{snapshot?.waiting_to_organise_count
        ? '最近有開發活動，還沒有整理好的進度。' : '目前沒有足夠的紀錄判斷開發進度。'}</p>}
      {offline ? <p role="status" className="brief-note">暫時無法更新，保留上次紀錄。</p>
        : !snapshot ? <p className="brief-note">目前連線的服務未提供進度資料。</p>
        : notice && <p className="brief-note">{notice}</p>}
      {cards.length > 0 && <section className="work-board" aria-label="工作看板">
        {lanes.map(lane => <section key={lane.key} className="work-lane" data-lane={lane.key} aria-label={lane.label}>
          <h4>{lane.label}<span>{lane.count}</span></h4>
          {lane.count === 0 && <p>尚無紀錄</p>}
          {lane.cards.map(card => <Card key={card.id} card={card} />)}
          {lane.older.length > 0 && <details className="work-older">
            <summary>超過 30 天沒動的 {lane.older.length} 項</summary>
            {lane.older.map(card => <Card key={card.id} card={card} />)}
          </details>}
        </section>)}
      </section>}
    </section>
  );
}

function modelName(model) {
  return model.replace(/^claude-(sonnet|opus|haiku)-(\d+)-(\d+)$/i, (_,name,a,b) =>
    name[0].toUpperCase()+name.slice(1)+' '+a+'.'+b).replace(/^gpt-/i,'GPT ').replace(/-(astra|terra|luna|sol)$/i,(_,role)=>' '+role);
}
