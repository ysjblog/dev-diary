import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

// Notion 風格的單一輸入框：每一行是一個 block，輸入 `# ` / `## ` / `### `、`- `、`1. `
// 會立即變成標題 / 項目符號 / 編號清單的外觀。內容仍以純 Markdown 字串儲存，
// 因此備忘錄卡片的 MarkdownContent 顯示不受影響。

let blockSeq = 0;
const newId = () => {
  blockSeq += 1;
  return `b${blockSeq}`;
};

export function parseLine(line) {
  const heading = /^(#{1,3}) (.*)$/.exec(line);
  if (heading) return { type: `h${heading[1].length}`, text: heading[2] };
  const bullet = /^[-*] (.*)$/.exec(line);
  if (bullet) return { type: 'ul', text: bullet[1] };
  const numbered = /^\d+\. (.*)$/.exec(line);
  if (numbered) return { type: 'ol', text: numbered[1] };
  return { type: 'p', text: line };
}

export function parseMarkdown(value) {
  return String(value ?? '').split('\n').map((line) => ({ id: newId(), ...parseLine(line) }));
}

export function serializeBlocks(blocks) {
  let counter = 0;
  return blocks.map((block) => {
    if (block.type === 'ol') {
      counter += 1;
      return `${counter}. ${block.text}`;
    }
    counter = 0;
    if (block.type === 'h1') return `# ${block.text}`;
    if (block.type === 'h2') return `## ${block.text}`;
    if (block.type === 'h3') return `### ${block.text}`;
    if (block.type === 'ul') return `- ${block.text}`;
    return block.text;
  }).join('\n');
}

function olNumbers(blocks) {
  let counter = 0;
  return blocks.map((block) => {
    if (block.type === 'ol') {
      counter += 1;
      return counter;
    }
    counter = 0;
    return 0;
  });
}

function BlockInput({ block, marker, placeholder, registerRef, onChange, onKeyDown, onFocus, onBlur }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    node.style.height = 'auto';
    node.style.height = `${node.scrollHeight}px`;
  }, [block.text, block.type]);
  // 必須用 layout effect：父層的「換行後聚焦」也在 layout 階段執行，
  // 若這裡晚到 passive effect，新行的 textarea 還沒登記就找不到，游標不會跳過去。
  useLayoutEffect(() => {
    registerRef(block.id, ref.current);
    return () => registerRef(block.id, null);
  }, [block.id, registerRef]);
  return (
    <div className={`nb-row nb-${block.type}`}>
      {marker ? <span className="nb-marker" aria-hidden="true">{marker}</span> : null}
      <textarea
        ref={ref}
        className="nb-input"
        rows={1}
        value={block.text}
        placeholder={placeholder}
        onChange={onChange}
        onKeyDown={onKeyDown}
        onFocus={onFocus}
        onBlur={onBlur}
      />
    </div>
  );
}

export default function MarkdownComposer({
  id,
  value,
  onChange,
  placeholder,
  compact = false,
  className = '',
}) {
  const [blocks, setBlocks] = useState(() => parseMarkdown(value));
  const [focusedId, setFocusedId] = useState(null);
  const refs = useRef(new Map());
  const pendingFocus = useRef(null);
  const lastEmitted = useRef(String(value ?? ''));

  // 外部改動（例如送出後清空）時，重新同步內部 blocks。
  useEffect(() => {
    const next = String(value ?? '');
    if (next !== lastEmitted.current) {
      lastEmitted.current = next;
      setBlocks(parseMarkdown(next));
    }
  }, [value]);

  useLayoutEffect(() => {
    const target = pendingFocus.current;
    if (!target) return;
    const node = refs.current.get(target.id);
    if (node) {
      node.focus();
      const pos = target.caret === 'end' ? node.value.length : target.caret;
      node.setSelectionRange(pos, pos);
      pendingFocus.current = null;
    }
  });

  const registerRef = React.useCallback((blockId, node) => {
    if (node) refs.current.set(blockId, node);
    else refs.current.delete(blockId);
  }, []);

  const commit = (next, focus) => {
    const nextBlocks = next.length > 0 ? next : [{ id: newId(), type: 'p', text: '' }];
    pendingFocus.current = focus || null;
    setBlocks(nextBlocks);
    const serialized = serializeBlocks(nextBlocks);
    lastEmitted.current = serialized;
    onChange(serialized);
  };

  const handleChange = (index, event) => {
    const raw = event.target.value;
    const block = blocks[index];
    if (raw.includes('\n')) {
      // 貼上多行：逐行拆成 block。
      const parts = raw.split('\n').map(parseLine);
      const inserted = parts.map((part, i) => (
        i === 0 && block.type !== 'p' ? { id: block.id, type: block.type, text: part.text } : { id: i === 0 ? block.id : newId(), ...part }
      ));
      const next = [...blocks.slice(0, index), ...inserted, ...blocks.slice(index + 1)];
      commit(next, { id: inserted[inserted.length - 1].id, caret: 'end' });
      return;
    }
    if (block.type === 'p') {
      const shortcut = /^(#{1,3}|[-*]|\d+\.) /.exec(raw);
      if (shortcut) {
        const { type, text } = parseLine(raw);
        const next = blocks.map((b, i) => (i === index ? { ...b, type, text } : b));
        commit(next, { id: block.id, caret: 0 });
        return;
      }
    }
    commit(blocks.map((b, i) => (i === index ? { ...b, text: raw } : b)), null);
  };

  const handleKeyDown = (index, event) => {
    const block = blocks[index];
    const node = event.target;
    if (event.nativeEvent.isComposing || event.keyCode === 229) return; // 中文輸入法選字中
    const atStart = node.selectionStart === 0 && node.selectionEnd === 0;
    const atEnd = node.selectionStart === node.value.length && node.selectionEnd === node.value.length;

    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if ((block.type === 'ul' || block.type === 'ol') && block.text === '') {
        commit(blocks.map((b, i) => (i === index ? { ...b, type: 'p' } : b)), { id: block.id, caret: 0 });
        return;
      }
      const before = node.value.slice(0, node.selectionStart);
      const after = node.value.slice(node.selectionEnd);
      const nextType = block.type === 'ul' || block.type === 'ol' ? block.type : 'p';
      const created = { id: newId(), type: nextType, text: after };
      const next = [
        ...blocks.slice(0, index),
        { ...block, text: before },
        created,
        ...blocks.slice(index + 1),
      ];
      commit(next, { id: created.id, caret: 0 });
      return;
    }
    if (event.key === 'Backspace' && atStart) {
      if (block.type !== 'p') {
        event.preventDefault();
        commit(blocks.map((b, i) => (i === index ? { ...b, type: 'p' } : b)), { id: block.id, caret: 0 });
        return;
      }
      if (index > 0) {
        event.preventDefault();
        const prev = blocks[index - 1];
        const merged = { ...prev, text: prev.text + block.text };
        const next = [...blocks.slice(0, index - 1), merged, ...blocks.slice(index + 1)];
        commit(next, { id: prev.id, caret: prev.text.length });
      }
      return;
    }
    if (event.key === 'ArrowUp' && atStart && index > 0) {
      event.preventDefault();
      pendingFocus.current = { id: blocks[index - 1].id, caret: 'end' };
      setBlocks((current) => [...current]);
      return;
    }
    if (event.key === 'ArrowDown' && atEnd && index < blocks.length - 1) {
      event.preventDefault();
      pendingFocus.current = { id: blocks[index + 1].id, caret: 0 };
      setBlocks((current) => [...current]);
    }
  };

  const numbers = olNumbers(blocks);
  const isEmpty = blocks.length === 1 && blocks[0].text === '' && blocks[0].type === 'p';

  return (
    <div
      id={id}
      className={`notion-editor${compact ? ' compact' : ''}${className ? ` ${className}` : ''}`}
      role="group"
      aria-label="備忘錄內容（支援 # 標題、- 項目符號、1. 編號清單）"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          const last = blocks[blocks.length - 1];
          refs.current.get(last.id)?.focus();
        }
      }}
    >
      {blocks.map((block, index) => (
        <BlockInput
          key={block.id}
          block={block}
          marker={block.type === 'ul' ? '•' : block.type === 'ol' ? `${numbers[index]}.` : null}
          placeholder={isEmpty && index === 0 ? placeholder : (focusedId === block.id && block.type === 'p' && block.text === '' ? "輸入文字，或用 # 標題、- 清單、1. 編號" : '')}
          registerRef={registerRef}
          onChange={(event) => handleChange(index, event)}
          onKeyDown={(event) => handleKeyDown(index, event)}
          onFocus={() => setFocusedId(block.id)}
          onBlur={() => setFocusedId((current) => (current === block.id ? null : current))}
        />
      ))}
    </div>
  );
}
