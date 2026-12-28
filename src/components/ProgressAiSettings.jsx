import React, { useEffect, useState } from 'react';
import { fetchProgressAi, setProgressAi, progressReason, compactAiVisibility } from '../api/progress.js';

export default function ProgressAiSettings({ allowed, settingsRevision, compact = false }) {
  const [state, setState] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let active = true;
    setState(null);
    fetchProgressAi().then(value => { if (active) { setState(value); setError(''); } }).catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [settingsRevision]);
  const provider = state?.provider;
  const change = async enabled => {
    setSaving(true); setError('');
    try {
      const input = enabled ? { enabled: true, agent_id: provider.agent_id, consent_fingerprint: provider.fingerprint } : { enabled: false };
      setState(await setProgressAi(input));
    } catch (err) {
      setError(err.message);
      try { setState(await fetchProgressAi()); } catch { setState(null); }
    } finally { setSaving(false); }
  };
  const compactVisibility = compactAiVisibility(state);
  if (compact && !compactVisibility.show) return null;
  return <section className="settings-section settings-section-wide">
    <div className="settings-section-head"><div><h3>使用 AI 整理專案進度</h3></div></div>
    <p>目前工具：{provider?.display_name || '未知'}。</p>
    <p>開啟後，會將遮蔽過的提問與回覆交給這個工具整理；遮蔽無法保證移除所有敏感內容。{provider?.cloud ? '內容會離開這台 Mac，傳送至雲端。' : ''}</p>
    {provider?.remote_host && <p>此工具位於遠端主機 {provider.remote_host}，內容會傳送至該主機。</p>}
    <p>對話透過程式的標準輸入傳遞，工具或系統仍可能暴露處理內容；程式會要求不保留對話歷史，但無法保證其他軟體不會記錄。</p>
    {provider?.kind === 'codex' && <p>Codex 的隔離環境不能連線至本機服務或代理；若隔離或登入更新檢查失敗，就不會傳送對話。</p>}
    {state?.reason && <p className="settings-hint">{progressReason(state.reason, state.usable_providers)}</p>}
    {error && <p className="settings-alert" role="alert">{error}</p>}
    {compact ? (compactVisibility.showConsent && <button className="btn" disabled={!allowed || saving || !state || !provider?.fingerprint || provider.kind === 'unsupported'} onClick={() => change(true)}>同意並開啟</button>) : <label className="settings-toggle-row"><span>同意使用上述工具整理進度</span><input type="checkbox" checked={Boolean(state?.enabled)} disabled={!allowed || saving || !state || (!state.enabled && (!provider?.fingerprint || provider.kind === 'unsupported'))} onChange={event => change(event.target.checked)} /></label>}
  </section>;
}
