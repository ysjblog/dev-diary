import { useEffect, useId, useRef, useState } from 'react';

// Hover for one second before the explanation floats in. Keyboard focus shows it
// immediately so the information is never mouse-only.
export const TIP_DELAY_MS = 1000;

export function InfoTip({ lines, children, align = 'start', className = '' }) {
  const [open, setOpen] = useState(false);
  const timer = useRef(null);
  const id = useId();
  const clear = () => { if (timer.current) { clearTimeout(timer.current); timer.current = null; } };
  const show = (ms) => { clear(); timer.current = setTimeout(() => setOpen(true), ms); };
  const hide = () => { clear(); setOpen(false); };
  useEffect(() => clear, []);
  const items = (Array.isArray(lines) ? lines : [lines]).filter(Boolean);
  if (!items.length) return <span className={className}>{children}</span>;
  return (
    <span className={`rs-tip ${className}`} onMouseEnter={() => show(TIP_DELAY_MS)} onMouseLeave={hide}
      onFocus={() => show(0)} onBlur={hide} onKeyDown={(e) => { if (e.key === 'Escape') hide(); }}>
      <span className="rs-tip-trigger" tabIndex={0} aria-describedby={open ? id : undefined}>{children}</span>
      {open && (
        <span role="tooltip" id={id} className={`rs-tip-pop rs-tip-${align}`}>
          {items.map((line, index) => <span className="rs-tip-line" key={index}>{line}</span>)}
        </span>
      )}
    </span>
  );
}

export function InfoGlyph() {
  return (
    <svg className="rs-info-glyph" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" />
    </svg>
  );
}

export function StatusBadge({ tone, children, details }) {
  return (
    <InfoTip lines={details} align="end" className="rs-badge-tip">
      <span className={`rs-badge rs-badge-${tone}`}><span className="rs-badge-dot" aria-hidden="true" />{children}</span>
    </InfoTip>
  );
}

// One registered task: name + status badge, three key facts, optional attention
// note, and the action buttons (all visible, no overflow menu).
export function TargetCard({ name, model, actions }) {
  return (
    <article className={`rs-card rs-card-${model.tone}`}>
      <header className="rs-card-head">
        <strong className="rs-card-name" title={name}>{name}</strong>
        <div className="rs-card-actions">{actions}</div>
        <StatusBadge tone={model.tone} details={model.details}>{model.badge}</StatusBadge>
      </header>
      <dl className="rs-cells">
        {model.cells.map((cell) => (
          <div className="rs-cell" key={cell.label}>
            <dt>{cell.label}</dt>
            <dd title={cell.value}>{cell.value}</dd>
          </div>
        ))}
      </dl>
      {model.note && <p className="rs-card-note" role="alert">{model.note}</p>}
    </article>
  );
}

export function ColumnHead({ brand, title, tipLines, enabled, onToggle, disabled, children }) {
  return (
    <div className="rs-col-head">
      <div className="rs-col-title">
        <span className={`rs-brand-dot rs-brand-${brand}`} aria-hidden="true" />
        <InfoTip lines={tipLines}><h2>{title}<InfoGlyph /></h2></InfoTip>
      </div>
      <label className="rs-toggle">
        <span>自動續跑</span>
        <span className="switch">
          <input type="checkbox" checked={enabled} onChange={onToggle} disabled={disabled} aria-label={`${title}：啟用自動續跑`} />
          <span className="slider"></span>
        </span>
      </label>
      {children}
    </div>
  );
}
