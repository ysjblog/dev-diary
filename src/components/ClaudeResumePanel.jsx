import { useCallback, useEffect, useState } from 'react';
import {
  deleteClaudeResumeTarget, fetchClaudeResume, fetchClaudeResumeCandidates,
  patchClaudeResume, patchClaudeResumeTarget, registerClaudeResume, resumeClaudeTargetNow, claudeRelaunchStatusLabel,
} from '../api/claudeResume.js';
import { claudeCardModel, sortTargetsNewestFirst } from '../api/resumeCardModel.js';
import { ColumnHead, InfoTip, TargetCard } from './ResumeShared.jsx';

const CLAUDE_TIP = [
  '從清單選一個 Claude Code Desktop 任務註冊。只要該任務因「額度用完」停住，恢復時間到後 DevDiary 會對同一個 session 送出一次「繼續」。',
  '安全設計：只有「額度訊息是對話最後一筆」才會送；你已經手動接續的任務不會重送；任何不確定的狀況都停下來等你確認，不會自動重試。',
  '若 Claude 在額度快用完時自行收尾（Desktop 會這樣），DevDiary 一樣視為「額度用完」；因為 Claude 不會記下恢復時間，會以最晚預估時間排程，額度恢復後可按「現在續跑」提早送出。',
  '續跑以背景方式執行 claude -p --resume，沿用該任務在 Desktop 設定的權限模式。結果會寫進同一份對話紀錄。Desktop 畫面不會自己更新，所以開啟「完成後重開 Desktop」時，會在本輪續跑全部跑完、Desktop 沒有工作且電腦閒置 2 分鐘後，正常關閉並重開一次（不強制關閉）。',
  '重開後，手機的 Remote Control 需要自己重新連接；Desktop 裡啟動的預覽伺服器也會停止，訊息框裡還沒送出的文字可能不會保留。',
  '需要 DevDiary 背景服務在執行、Mac 保持開機且已登入。額度恢復時間來自 Claude 的訊息，並多等 90 秒才送出。無法保證 Claude 何時開始處理，也不保證工作一次就能完成。',
];

export default function ClaudeResumePanel({ formatTs }) {
  const [snapshot, setSnapshot] = useState(null);
  const [candidates, setCandidates] = useState([]);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    try {
      const [state, list] = await Promise.all([fetchClaudeResume(), fetchClaudeResumeCandidates()]);
      setSnapshot(state.claude_session_resume);
      setCandidates(list.candidates || []);
      setError('');
    } catch (e) { setError(e.message); }
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 15000);
    return () => clearInterval(timer);
  }, [refresh]);

  const run = async (action, failure) => {
    setBusy(true);
    try {
      const body = await action();
      setSnapshot(body.claude_session_resume);
      setError('');
      const list = await fetchClaudeResumeCandidates().catch(() => null);
      if (list) setCandidates(list.candidates || []);
      return true;
    } catch (e) {
      setError(`${failure}：${e.message}`);
      return false;
    } finally { setBusy(false); }
  };

  const ref = selected;
  const targets = sortTargetsNewestFirst(snapshot?.targets);
  const relaunch = snapshot?.desktop_relaunch;
  const relaunchLabel = claudeRelaunchStatusLabel(relaunch, !!snapshot?.enabled, formatTs);
  const ready = snapshot !== null;
  const groups = [...candidates.reduce((acc, c) => {
    const name = c.cwd.split('/').filter(Boolean).slice(-1)[0] || c.cwd;
    acc.set(name, [...(acc.get(name) || []), c]);
    return acc;
  }, new Map())];

  return (
    <section className="rs-col" aria-label="Claude 額度恢復續跑">
      <ColumnHead brand="claude" title="Claude Code Desktop 額度恢復續跑" tipLines={CLAUDE_TIP}
        enabled={!!snapshot?.enabled} disabled={!ready || busy}
        onToggle={(e) => run(() => patchClaudeResume({ enabled: e.target.checked }), 'Claude 續跑設定失敗')}>
        <div className="rs-status" role="status">
          <span className={`rs-pulse ${ready && snapshot.enabled ? 'rs-pulse-ok' : 'rs-pulse-warn'}`}>
            <i aria-hidden="true" />{!ready ? (error ? '無法讀取' : '讀取中…') : snapshot.enabled ? '已啟用' : '未啟用'}
          </span>
          <span className="rs-count">{targets.length} 個任務</span>
        </div>
      </ColumnHead>
      {error && <p className="rs-alert" role="alert">{error}</p>}
      {snapshot?.cli_login?.state === 'logged_out' && (
        <p className="rs-alert" role="alert">
          <strong>背景用的 claude 指令未登入</strong>，額度恢復時無法自動續跑。請在終端機執行 <code>claude auth login</code>（Desktop App 的登入是另外一份，不能共用）。
        </p>
      )}

      {relaunchLabel && (
        <div className="rs-relaunch">
          <label className="rs-toggle">
            <span>完成後重開 Desktop</span>
            <span className="switch">
              <input type="checkbox" checked={relaunch.enabled} disabled={busy} aria-label="續跑完成後重開 Claude Desktop"
                onChange={(e) => run(() => patchClaudeResume({ relaunch_desktop: e.target.checked }), '重開 Desktop 設定失敗')} />
              <span className="slider"></span>
            </span>
          </label>
          <p className="rs-relaunch-status" role="status">{relaunchLabel.status}</p>
          {relaunchLabel.last && <p className="rs-relaunch-last">{relaunchLabel.last}</p>}
          <p className="rs-relaunch-note">重開後，手機的 Remote Control 需自行重新連接。</p>
        </div>
      )}

      <form className="rs-register rs-register-claude" onSubmit={async (e) => {
        e.preventDefault();
        if (!ready || busy || !ref) return;
        if (await run(() => registerClaudeResume(ref, ''), 'Claude 續跑註冊失敗')) { setSelected(''); }
      }}>
        <select className="wizard-input" aria-label="選擇 Claude Code 任務" value={selected} disabled={!ready || busy} onChange={(e) => setSelected(e.target.value)}>
          <option value="">{candidates.length ? '選擇要監看的 Claude Code 任務…' : '沒有可註冊的任務'}</option>
          {groups.map(([name, items]) => (
            <optgroup key={name} label={name}>
              {items.map((c) => <option key={c.session_id} value={c.session_id}>{c.title}</option>)}
            </optgroup>
          ))}
        </select>
        <button className="btn btn-primary" type="submit" disabled={!ready || busy || !ref}>{busy ? '處理中...' : '註冊任務'}</button>
      </form>

      <div className="rs-list-head"><span>已註冊任務</span></div>
      <div className="rs-cards">
        {ready && targets.length === 0 && <p className="rs-empty">還沒有註冊任務。從上方清單選一個 Claude Code 任務即可開始監看。</p>}
        {targets.map((t) => {
          const needsReview = t.state === 'needs_review' || t.state === 'missing';
          return (
            <TargetCard key={t.session_id} name={t.display_name}
              model={claudeCardModel(t, { globalEnabled: snapshot.enabled, formatTs })}
              actions={<>
                {t.enabled && snapshot.enabled && t.state === 'waiting' && (
                  <button className="btn btn-primary" type="button" disabled={busy}
                    onClick={() => run(() => resumeClaudeTargetNow(t.session_id), 'Claude 現在續跑失敗')}>現在續跑</button>
                )}
                {t.enabled && needsReview && (
                  <button className="btn btn-primary" type="button" disabled={busy}
                    onClick={() => run(() => patchClaudeResumeTarget(t.session_id, { enabled: true }), 'Claude 任務重新監看失敗')}>重新監看</button>
                )}
                <button className="btn" type="button" disabled={busy}
                  onClick={() => run(() => patchClaudeResumeTarget(t.session_id, { enabled: !t.enabled }), 'Claude 任務更新失敗')}>
                  {t.enabled ? '暫停' : needsReview ? '重新監看' : '繼續監看'}
                </button>
                <button className="btn" type="button" disabled={busy}
                  onClick={() => run(() => deleteClaudeResumeTarget(t.session_id), 'Claude 任務註銷失敗')}>註銷</button>
              </>} />
          );
        })}
      </div>
    </section>
  );
}
