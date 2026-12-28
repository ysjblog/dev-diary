import { useEffect, useState } from 'react';
import {
  isRecentWorkerHeartbeat, preRegistrationReadinessLabel, watchdogStatusLabel,
} from '../api/codexTargetStatus.js';
import { codexDeepLink, fetchCodexResumeCandidates, groupByProject } from '../api/codexResumeCandidates.js';
import { codexCardModel, sortTargetsNewestFirst } from '../api/resumeCardModel.js';
import { ColumnHead, InfoTip, TargetCard } from './ResumeShared.jsx';

const CODEX_TIP = [
  '從清單選任務，或貼上 Codex 任務 deep link；名稱只供你辨識，真正定位使用 thread ID。清單只列你自己在 Codex Desktop 開、且尚未被 Codex 壓縮的任務。可同時註冊多個任務，視窗大小與位置不影響定位。',
  '續跑要求會排入 Codex 訊息佇列，待 Desktop 處理；送出不代表工作已開始或完成。暫停只停止後續送出，不會取消已排入的要求。',
  '僅避免 DevDiary 自己重送；在 Codex 手動排入的訊息可能無法偵測。最後檢查後若任務又有活動，仍可能重複送出。',
  '只在精確額度錯誤與恢復時間成立後，透過本機 Codex CLI 對該 UUID 送出固定「繼續」。訊息排入佇列後，會自動開啟並切換到該 Codex 任務；不需要 Accessibility 權限。Mac 須保持醒著且已登入桌面。「已送出續跑要求」不代表工作已開始或完成；開啟失敗時會停止，不會重送。',
];

export default function CodexResumeColumn({
  resume = {}, runtimeStatus, runtimeHealth, formatTs, registering = false,
  onRegister, onPatch, onPatchTarget, onDeleteTarget,
}) {
  const [deepLink, setDeepLink] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [monitorNow, setMonitorNow] = useState(Date.now());
  const [watchdogStatus, setWatchdogStatus] = useState(null);
  const [list, setList] = useState({ available: null, candidates: [] });
  const [selected, setSelected] = useState('');
  const registeredKey = (resume.targets || []).map((target) => target.thread_id).join();

  useEffect(() => {
    let active = true;
    const load = async () => { const next = await fetchCodexResumeCandidates(); if (active) setList(next); };
    void load(); const timer = window.setInterval(() => { void load(); }, 15_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [registeredKey]);

  useEffect(() => { const timer = window.setInterval(() => setMonitorNow(Date.now()), 10_000); return () => window.clearInterval(timer); }, []);
  useEffect(() => {
    if (!window.__TAURI_INTERNALS__ && !window.location.protocol.startsWith('tauri')) return undefined;
    let active = true, sequence = 0;
    const refresh = async () => {
      const current = ++sequence; setWatchdogStatus(null);
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const value = await invoke('monitor_watchdog_status');
        if (active && current === sequence) setWatchdogStatus(value);
      } catch { if (active && current === sequence) setWatchdogStatus(null); }
    };
    void refresh(); const timer = window.setInterval(() => { void refresh(); }, 30_000);
    const visible = () => { if (document.visibilityState === 'visible') void refresh(); };
    window.addEventListener('focus', refresh); document.addEventListener('visibilitychange', visible);
    return () => { active = false; window.clearInterval(timer); window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', visible); };
  }, []);

  const monitorLive = isRecentWorkerHeartbeat(resume.monitor_last_tick_ms, monitorNow, watchdogStatus);
  const stateLabel = resume.handover_in_progress ? '背景服務交接未完成，自動續跑暫停中；請稍候，若未恢復請重新啟動 DevDiary' : !resume.enabled ? '全域監看已暫停' : monitorLive ? '背景服務最近有回報' : '背景監看未連線或狀態未知';
  const mutationsEnabled = runtimeStatus?.status === 'connected' && !resume.handover_in_progress && Boolean(runtimeHealth?.verified_core_target);
  const readiness = preRegistrationReadinessLabel(runtimeHealth, resume);
  const watchdog = watchdogStatusLabel(watchdogStatus, monitorNow);
  const targets = sortTargetsNewestFirst(resume.targets);
  const alerts = [];
  if (watchdogStatus?.status === 'attention') alerts.push(watchdog);
  if (/不支援|尚未準備/.test(readiness)) alerts.push(readiness);
  const healthy = monitorLive && resume.enabled && !resume.handover_in_progress;
  const canRegister = !registering && mutationsEnabled && deepLink.trim() && displayName.trim();
  const picked = list.candidates.find((item) => item.thread_id === selected);
  const emptyOption = list.available === null ? '讀取任務清單中…' : !list.available ? '讀不到任務清單，請改貼 deep link'
    : list.candidates.length ? '選擇要監看的 Codex 任務…' : '沒有可註冊的任務';

  return (
    <section className="rs-col" aria-label="Codex 額度恢復續跑">
      <ColumnHead brand="codex" title="Codex Desktop 額度恢復續跑" tipLines={CODEX_TIP}
        enabled={!!resume.enabled} disabled={!mutationsEnabled} onToggle={(e) => onPatch({ enabled: e.target.checked })}>
        <div className="rs-status" role="status">
          <InfoTip lines={[stateLabel, watchdog, readiness]}>
            <span className={`rs-pulse ${healthy ? 'rs-pulse-ok' : 'rs-pulse-warn'}`}><i aria-hidden="true" />{healthy ? '背景服務運作中' : '背景服務待確認'}</span>
          </InfoTip>
          <span className="rs-count">{targets.length} 個任務</span>
        </div>
      </ColumnHead>
      {alerts.map((text) => <p className="rs-alert" role="alert" key={text}>{text}</p>)}

      <form className="rs-register rs-register-pick" onSubmit={async (e) => {
        e.preventDefault();
        if (registering || !mutationsEnabled || !picked) return;
        if (await onRegister(codexDeepLink(picked.thread_id), picked.title)) setSelected('');
      }}>
        <select className="wizard-input" aria-label="選擇 Codex 任務" value={picked ? selected : ''} disabled={!mutationsEnabled} onChange={(e) => setSelected(e.target.value)}>
          <option value="">{emptyOption}</option>
          {groupByProject(list.candidates).map(([name, items]) => (
            <optgroup key={name} label={name}>
              {items.map((item) => <option key={item.thread_id} value={item.thread_id}>{item.title}</option>)}
            </optgroup>
          ))}
        </select>
        <button className="btn btn-primary" type="submit" disabled={registering || !mutationsEnabled || !picked}>{registering ? '註冊中...' : '註冊任務'}</button>
      </form>

      <details className="rs-manual" open={list.available === false ? true : undefined}>
        <summary>清單找不到？改貼 deep link</summary>
        <form className="rs-register" onSubmit={async (e) => {
          e.preventDefault();
          if (!canRegister) return;
          const registered = await onRegister(deepLink, displayName);
          if (registered) { setDeepLink(''); setDisplayName(''); }
        }}>
          <input className="wizard-input" value={deepLink} onChange={(e) => setDeepLink(e.target.value)} aria-label="Codex 任務 deep link"
            placeholder="codex://threads/xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" disabled={!mutationsEnabled} />
          <input className="wizard-input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} aria-label="Codex 任務名稱"
            placeholder="目前 Codex 任務名稱" disabled={!mutationsEnabled} />
          <button className="btn btn-primary" type="submit" disabled={!canRegister}>{registering ? '註冊中...' : '註冊任務'}</button>
        </form>
      </details>

      <div className="rs-list-head"><span>已註冊任務</span></div>
      <div className="rs-cards">
        {targets.length === 0 && <p className="rs-empty">還沒有註冊任務。從上方清單選一個 Codex 任務即可開始監看。</p>}
        {targets.map((target) => (
          <TargetCard key={target.thread_id} name={target.display_name}
            model={codexCardModel(target, { globalEnabled: resume.enabled, formatTs, now: monitorNow, workerLive: monitorLive, handover: resume.handover_in_progress })}
            actions={<>
              <button className="btn" type="button" disabled={!mutationsEnabled} onClick={() => onPatchTarget(target.thread_id, { enabled: !target.enabled })}>{target.enabled ? '暫停' : '繼續監看'}</button>
              <button className="btn" type="button" disabled={!mutationsEnabled} onClick={() => {
                const nextName = window.prompt('輸入新的任務名稱', target.display_name);
                if (nextName !== null && nextName.trim() && nextName.trim() !== target.display_name) onPatchTarget(target.thread_id, { display_name: nextName });
              }}>重新命名</button>
              <button className="btn" type="button" disabled={!mutationsEnabled} onClick={() => onDeleteTarget(target.thread_id)}>註銷</button>
            </>} />
        ))}
      </div>
    </section>
  );
}
