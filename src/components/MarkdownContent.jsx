import React, { forwardRef } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

const MarkdownContent = forwardRef(function MarkdownContent({ source, className = '' }, ref) {
  return (
    <div ref={ref} className={`markdown-content ${className}`.trim()}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>{String(source ?? '')}</ReactMarkdown>
    </div>
  );
});

export default MarkdownContent;
