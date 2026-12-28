// Keep this module dependency-free so worker threads and Core use identical rules.
const secret = '[redacted-secret]';

// Return the first position after a value, including a closing quote when present.
function consumeValue(text, i) {
  const close = { '"': '"', "'": "'", '`': '`', '“': '”' }[text[i]];
  if (close) {
    i++;
    while (i < text.length && text[i] !== '\n' && text[i] !== '\r') {
      if (text[i] === '\\' && i + 1 < text.length && text[i + 1] !== '\n' && text[i + 1] !== '\r') i += 2;
      else if (text[i++] === close) break;
    }
    return i;
  }
  while (i < text.length && !/[\s,;&}\]>) ]/.test(text[i])) i++;
  return i;
}

function maskKeyValues(text) {
  const words = /[A-Za-z0-9_-]+|密碼|金鑰|權杖/g;
  const sensitive = /token|secret|passwd|password|pwd|passphrase|credential|signature|api[_-]?key|private[_-]?key|access[_-]?key|source_log_ref/i;
  const queryKeys = /^(?:key|sig|code|auth)$/i;
  const flags = /^--(?:password|token|secret|api-key)$/i;
  let result = '';
  let copied = 0;
  let match;
  while ((match = words.exec(text))) {
    const name = match[0];
    const chinese = name === '密碼' || name === '金鑰' || name === '權杖';
    const flag = flags.test(name) && (match.index === 0 || /\s/.test(text[match.index - 1]));
    const curl = name === '-u' && (match.index === 0 || /\s/.test(text[match.index - 1]));
    const query = match.index > 0 && (text[match.index - 1] === '?' || text[match.index - 1] === '&');
    if (!chinese && !flag && !curl && !sensitive.test(name) && !(query && queryKeys.test(name))) continue;
    let i = words.lastIndex;
    if (chinese && (text[i] === '是' || text[i] === '為')) i++;
    if (text[i] === '"' || text[i] === "'" || text[i] === '`' || text[i] === '”') i++;
    const beforeSpace = i;
    while (text[i] === ' ' || text[i] === '\t') i++;
    if (curl || (flag && i !== beforeSpace && text[i] !== '=' && text[i] !== ':' && text[i] !== '：')) {
      if (i === beforeSpace) continue;
    } else if (text[i] === ':' || text[i] === '=' || text[i] === '：') {
      i++;
      while (text[i] === ' ' || text[i] === '\t') i++;
    } else if (!chinese || (i === beforeSpace && !/[是為]/.test(text[words.lastIndex] || ''))) {
      continue;
    }
    const placeholder = /^\[redacted-(?:secret|path|email)\](?=$|[\s,;&}\]>)])/.exec(text.slice(i));
    if (placeholder) { words.lastIndex = i + placeholder[0].length; continue; }
    let end = consumeValue(text, i);
    if (text.startsWith('[redacted-', i)) {
      while (end < text.length && !/[\s,;&}>) ]/.test(text[end])) end++;
    }
    if (end === i) continue;
    // Preserve existing prose metrics; assignments and other token keys are masked.
    if (/^(?:tokens|max_tokens)$/i.test(name) && text.slice(beforeSpace, i).includes(':') && /^\d+$/.test(text.slice(i, end))) continue;
    if (curl && !text.slice(i, end).includes(':')) continue;
    result += text.slice(copied, i) + secret;
    copied = end;
    words.lastIndex = end;
  }
  return result + text.slice(copied);
}

function maskPrivateKeys(text) {
  const begin = /-----BEGIN [A-Z ]*PRIVATE KEY-----/g;
  const end = /-----END [A-Z ]*PRIVATE KEY-----/g;
  let result = '';
  let copied = 0;
  let match;
  while ((match = begin.exec(text))) {
    end.lastIndex = begin.lastIndex;
    const closing = end.exec(text);
    const next = closing ? end.lastIndex : text.length;
    result += text.slice(copied, match.index) + secret;
    copied = next;
    begin.lastIndex = next;
  }
  return result + text.slice(copied);
}

export function maskConversationText(value) {
  try {
    let text = String(value ?? '');
    // Bound the input before applying bounded patterns; oversized text is dropped.
    if (text.length > 1_000_000) return { ok: false };
    text = maskPrivateKeys(text);
    text = text.replace(/(?<![a-z0-9+.-])([a-z][a-z0-9+.-]{0,999999}:\/\/)[^\s/@?#]{1,1000000}@/gi, `$1${secret}@`);
    text = maskKeyValues(text);
    text = text.replace(/\b(authorization|x-api-key|set-cookie|cookie)([ \t]*:[ \t]*)[^\r\n]*/gi, (_m, name, separator) => `${name}${separator}${secret}`);
    text = text.replace(/\b(Bearer|Basic)[ \t]+[A-Za-z0-9+/_=.-]{12,}/gi, `$1 ${secret}`);
    text = text.replace(/\beyJ[A-Za-z0-9_-]{1,2048}\.eyJ[A-Za-z0-9_-]{1,2048}\.[A-Za-z0-9_-]{1,2048}\b/g, secret);
    text = text.replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|xox[a-z]-[A-Za-z0-9-]{12,}|gh[pousr]_[A-Za-z0-9_]{1,}|github_pat_[A-Za-z0-9_]{1,}|(?:AKIA|ASIA)[A-Za-z0-9]{16,}|AIza[A-Za-z0-9_-]{12,}|ya29\.[A-Za-z0-9_-]{12,})\b/g, secret);
    text = text.replace(/\b[\w.+-]{1,64}@[\w.-]{1,253}\.[A-Za-z]{2,63}\b/g, '[redacted-email]');
    // Quoted paths precede bare paths so spaces remain part of the path.
    text = text.replace(/(["'`])(?:\$HOME|~|[A-Za-z]:\\|\/(?!api\/))[^"'`\r\n]*\1/g, (path, quote) => {
      const inner = path.slice(1, -1);
      return /[\\/]/.test(inner) && !/^\/\d{4}\/\d{1,2}\/\d{1,2}$/.test(inner) ? `${quote}[redacted-path]${quote}` : path;
    });
    text = text.replace(/\bfile:\/\/\/[^\s"'`，。；,;)]+/gi, '[redacted-path]');
    text = text.replace(/(?<![A-Za-z0-9_./])\/(?:Users|Volumes|home|private|var|tmp|etc|opt|usr|Applications|Library|System)(?:\/[^\s"'`，。；,;:)?#]*)?(?![A-Za-z0-9_-])/g, '[redacted-path]');
    text = text.replace(/(?<![A-Za-z0-9_./:])(?:\$HOME\/|~\/|[A-Za-z]:\\)[^\s"'`，。；,;)]+/gu, '[redacted-path]');
    text = text.replace(/(?<![\p{L}\p{N}_./:])\/(?!\/|api\/)[^\s/"'`，。；,;:)?#]+\/[^\s"'`，。；,;:)?#]+/gu, (path) => /^\/\d{4}\/\d{1,2}\/\d{1,2}$/.test(path) ? path : '[redacted-path]');
    return { ok: true, value: text };
  } catch {
    return { ok: false };
  }
}

export function maskOrDrop(value) {
  const result = maskConversationText(value);
  return result.ok ? result.value : '';
}

export function maskAndTruncate(value, max) {
  const masked = maskOrDrop(value);
  return masked.length > max ? `${masked.slice(0, Math.max(0, max - 1))}…` : masked;
}
