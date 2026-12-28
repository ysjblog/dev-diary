/** Copy the exact Markdown source as plain text with a rendered HTML alternative. */
export async function copyMarkdownToClipboard(markdown, renderedHtml, options = {}) {
  if (typeof markdown !== 'string' || typeof renderedHtml !== 'string') {
    throw new TypeError('Markdown clipboard content must be strings.');
  }

  const clipboard = Object.hasOwn(options, 'clipboard')
    ? options.clipboard
    : globalThis.navigator?.clipboard;
  if (!clipboard) throw new Error('Clipboard API is unavailable.');

  const ClipboardItemType = Object.hasOwn(options, 'ClipboardItemType')
    ? options.ClipboardItemType
    : globalThis.ClipboardItem;
  const BlobType = Object.hasOwn(options, 'BlobType')
    ? options.BlobType
    : globalThis.Blob;

  if (typeof clipboard.write === 'function' && ClipboardItemType && BlobType) {
    try {
      const item = new ClipboardItemType({
        'text/plain': new BlobType([markdown], { type: 'text/plain' }),
        'text/html': new BlobType([renderedHtml], { type: 'text/html' }),
      });
      await clipboard.write([item]);
      return 'rich';
    } catch {
      // Some WebViews reject multi-format items; try the interoperable plain form.
    }
  }

  if (typeof clipboard.writeText === 'function') {
    await clipboard.writeText(markdown);
    return 'plain';
  }

  throw new Error('Clipboard write is unavailable.');
}
