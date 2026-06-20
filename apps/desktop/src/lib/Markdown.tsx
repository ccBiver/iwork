import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';
import rehypeHighlight from 'rehype-highlight';
import { openExternal } from './openExternal.ts';
import { Icon, ICON_PATHS } from './icons.tsx';

// 从 hast 节点递归取纯文本(代码经高亮后是嵌套 span,直接读 React children 不便)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function nodeText(node: any): string {
  if (!node) return '';
  if (node.type === 'text') return node.value ?? '';
  if (Array.isArray(node.children)) return node.children.map(nodeText).join('');
  return '';
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function CodeBlock({ node, children }: { node?: any; children?: React.ReactNode }) {
  const [copied, setCopied] = useState(false);
  const text = nodeText(node);
  return (
    <div className="md-codeblock">
      <button
        className="md-copy"
        title={copied ? '已复制' : '复制代码'}
        aria-label="复制代码"
        onClick={() => {
          void navigator.clipboard?.writeText(text).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        <Icon paths={copied ? ICON_PATHS.check : ICON_PATHS.copy} size={13} />
      </button>
      <pre>{children}</pre>
    </div>
  );
}

// 渲染 agent 回复里的 Markdown:代码块/行内代码/标题/列表/表格等,代码语法高亮 + 复制。样式见 .md(styles.css)
export function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkBreaks]}
        rehypePlugins={[[rehypeHighlight, { detect: true, ignoreMissing: true }]]}
        components={{
          pre: CodeBlock,
          a: ({ href, children }) => (
            <a
              href={href}
              onClick={(e) => {
                e.preventDefault();
                if (href) void openExternal(href);
              }}
            >
              {children}
            </a>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
