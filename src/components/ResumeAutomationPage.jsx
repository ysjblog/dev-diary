import CodexResumeColumn from './CodexResumeColumn.jsx';
import ClaudeResumePanel from './ClaudeResumePanel.jsx';

// Independent page: Codex on the left, Claude on the right (stacked when narrow).
export default function ResumeAutomationPage({ codex, formatTs }) {
  return (
    <div className="rs-page">
      <CodexResumeColumn {...codex} formatTs={formatTs} />
      <ClaudeResumePanel formatTs={formatTs} />
    </div>
  );
}
