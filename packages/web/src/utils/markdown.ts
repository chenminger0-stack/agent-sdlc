import { Marked } from 'marked';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const safeMarked = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html(token) {
      return escapeHtml(token.raw);
    },
    link(token) {
      const href = String(token.href || '');
      const allowed = /^(https?:\/\/|mailto:|\/|#)/i.test(href);
      const safeHref = allowed ? escapeHtml(href) : '#';
      const label = this.parser.parseInline(token.tokens);
      return `<a href="${safeHref}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    },
  },
});

export function renderSafeMarkdown(markdown: string): string {
  if (!markdown) return '';
  return safeMarked.parse(markdown, { async: false });
}

export function formatShortTime(iso: string | null | undefined): string {
  if (!iso) return '--:--:--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--:--';
  return d.toTimeString().slice(0, 8);
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return `${d.getMonth() + 1}/${d.getDate()} ${d.toTimeString().slice(0, 5)}`;
}

export function formatDuration(ms: number): string {
  if (!ms || ms < 1000) return `${ms || 0}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}
