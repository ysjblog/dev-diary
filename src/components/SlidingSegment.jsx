import React, { useLayoutEffect, useRef, useState } from 'react';

// 單層「滑動膠囊」篩選：一條膠囊內放所有選項，選中的高亮塊會滑到被選的按鈕底下。
// options: [{ key, label, tag? }]；tag 有值時前面顯示該標籤色點。
export default function SlidingSegment({ options, value, onChange, ariaLabel }) {
  const wrapRef = useRef(null);
  const btnRefs = useRef(new Map());
  const [thumb, setThumb] = useState(null);

  useLayoutEffect(() => {
    const update = () => {
      const node = btnRefs.current.get(value);
      const wrap = wrapRef.current;
      if (!node || !wrap) {
        setThumb(null);
        return;
      }
      setThumb({ left: node.offsetLeft, width: node.offsetWidth });
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [value, options]);

  return (
    <div className="sliding-segment" role="group" aria-label={ariaLabel} ref={wrapRef}>
      {thumb && (
        <span
          className="sliding-thumb"
          aria-hidden="true"
          style={{ transform: `translateX(${thumb.left}px)`, width: `${thumb.width}px` }}
        />
      )}
      {options.map((opt) => (
        <button
          key={opt.key}
          type="button"
          ref={(node) => {
            if (node) btnRefs.current.set(opt.key, node);
            else btnRefs.current.delete(opt.key);
          }}
          className={`sliding-btn${value === opt.key ? ' active' : ''}`}
          data-tag={opt.tag || undefined}
          aria-pressed={value === opt.key}
          onClick={() => onChange(opt.key)}
        >
          {opt.tag ? <i className="tag-dot" /> : null}
          {opt.label}
        </button>
      ))}
    </div>
  );
}
