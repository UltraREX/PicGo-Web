import type { LinkFormat } from './api/types.js';

export const linkFormatOptions: ReadonlyArray<{ value: LinkFormat; label: string }> = [
  { value: 'url', label: 'URL' },
  { value: 'markdown', label: 'Markdown' },
  { value: 'html', label: 'HTML' },
];

export function formatImageLink(url: string, format: LinkFormat): string {
  if (format === 'markdown') {
    const escaped = url.replace(/[()\\]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
    return `![](${escaped})`;
  }
  if (format === 'html') {
    const escaped = url.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<img src="${escaped}" alt="">`;
  }
  return url;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
