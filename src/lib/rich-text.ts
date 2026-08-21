export interface RichTextRun {
  text: string;
  bold?: boolean;
  underline?: boolean;
  color?: string;
  fontSize?: number;
}

export interface RichTextTableCell {
  blocks: RichTextBlock[];
  isHeader?: boolean;
}

export interface RichTextBlock {
  type: 'paragraph' | 'bullet' | 'table';
  runs?: RichTextRun[];
  rows?: RichTextTableCell[][];
  align?: 'left' | 'center' | 'right' | 'justify';
}

const HTML_TAG_REGEX = /<\/?[a-z][\s\S]*>/i;

const FONT_SIZE_VALUE_MAP: Record<string, number> = {
  '1': 10,
  '2': 12,
  '3': 14,
  '4': 16,
  '5': 18,
  '6': 24,
  '7': 32,
};

const FONT_SIZE_KEYWORD_MAP: Record<string, number> = {
  'x-small': 10,
  'small': 12,
  'medium': 14,
  'large': 18,
  'x-large': 24,
  'xx-large': 32,
  'xxx-large': 48,
};

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const normalizeTextNode = (value: string) => value.replace(/\u00a0/g, ' ');

const sanitizeColor = (value: string | null | undefined) => {
  if (!value || typeof document === 'undefined') return undefined;

  const probe = document.createElement('span');
  probe.style.color = '';
  probe.style.color = value;
  return probe.style.color || undefined;
};

const sanitizeTextAlign = (value: string | null | undefined) => {
  if (!value) return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'center') return 'center';
  if (normalized === 'right') return 'right';
  if (normalized === 'left') return 'left';
  if (normalized === 'justify') return 'justify';
  return undefined;
};

const sanitizeFontSize = (value: string | null | undefined) => {
  if (!value) return undefined;

  if (FONT_SIZE_VALUE_MAP[value]) return FONT_SIZE_VALUE_MAP[value];

  const normalizedValue = value.trim().toLowerCase();
  if (FONT_SIZE_KEYWORD_MAP[normalizedValue]) return FONT_SIZE_KEYWORD_MAP[normalizedValue];

  const numericValue = Number.parseFloat(value);
  if (!Number.isFinite(numericValue)) return undefined;

  if (value.endsWith('pt')) return Math.round(numericValue);
  if (value.endsWith('px')) return Math.round(numericValue * 0.75);
  return Math.round(numericValue);
};

const sanitizeBold = (value: string | null | undefined) => {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === 'bold' || normalized === 'bolder' || Number.parseInt(normalized, 10) >= 600;
};

const sanitizeUnderline = (value: string | null | undefined) => {
  if (!value) return false;
  return value.toLowerCase().includes('underline');
};

const buildAllowedStyle = (element: HTMLElement) => {
  const color = sanitizeColor(element.style.color || element.getAttribute('color'));
  const fontSize = sanitizeFontSize(element.style.fontSize || element.getAttribute('size'));
  const isBold = sanitizeBold(element.style.fontWeight);
  const isUnderline = sanitizeUnderline(element.style.textDecoration || element.style.textDecorationLine);
  const textAlign = sanitizeTextAlign(element.style.textAlign || element.getAttribute('align'));
  const styleParts: string[] = [];

  if (color) styleParts.push(`color: ${color}`);
  if (fontSize) styleParts.push(`font-size: ${fontSize}pt`);
  if (isBold) styleParts.push('font-weight: 700');
  if (isUnderline) styleParts.push('text-decoration: underline');
  if (textAlign) styleParts.push(`text-align: ${textAlign}`);

  return styleParts.join('; ');
};

const sanitizeNode = (node: Node): string => {
  if (node.nodeType === Node.TEXT_NODE) {
    return escapeHtml(normalizeTextNode(node.textContent || ''));
  }

  if (!(node instanceof HTMLElement)) return '';

  const tagName = node.tagName.toLowerCase();
  const normalizedTag =
    tagName === 'b'
      ? 'strong'
      : tagName === 'font'
        ? 'span'
        : tagName === 'div'
          ? 'p'
          : tagName;

  if (normalizedTag === 'br') return '<br />';

  const children = Array.from(node.childNodes).map(sanitizeNode).join('');

  if (!['p', 'ul', 'ol', 'li', 'strong', 'u', 'span', 'table', 'thead', 'tbody', 'tr', 'td', 'th'].includes(normalizedTag)) {
    return children;
  }

  const style = buildAllowedStyle(node);
  const attrs = style ? ` style="${style}"` : '';

  if (!children.trim() && (normalizedTag === 'p' || normalizedTag === 'li')) {
    return '';
  }

  return `<${normalizedTag}${attrs}>${children}</${normalizedTag}>`;
};

export const plainTextToRichText = (value: string | undefined) => {
  const text = (value || '').trim();
  if (!text) return '';

  const lines = text.split(/\r?\n/);
  const htmlParts: string[] = [];
  let bulletItems: string[] = [];

  const flushBullets = () => {
    if (bulletItems.length === 0) return;
    htmlParts.push(`<ul>${bulletItems.map((item) => `<li>${item}</li>`).join('')}</ul>`);
    bulletItems = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();

    if (!trimmed) {
      flushBullets();
      continue;
    }

    const bulletMatch = trimmed.match(/^[-*\u2022]\s+(.*)$/);
    if (bulletMatch) {
      bulletItems.push(escapeHtml(bulletMatch[1]));
      continue;
    }

    flushBullets();
    htmlParts.push(`<p>${escapeHtml(trimmed)}</p>`);
  }

  flushBullets();
  return htmlParts.join('');
};

export const sanitizeRichText = (value: string | undefined) => {
  if (!value) return '';
  if (!HTML_TAG_REGEX.test(value)) return plainTextToRichText(value);
  if (typeof DOMParser === 'undefined') return plainTextToRichText(value);

  const parsed = new DOMParser().parseFromString(value, 'text/html');
  return Array.from(parsed.body.childNodes).map(sanitizeNode).join('');
};

const pushRun = (runs: RichTextRun[], run: RichTextRun) => {
  if (!run.text) return;

  const previous = runs[runs.length - 1];
  if (
    previous &&
    previous.bold === run.bold &&
    previous.underline === run.underline &&
    previous.color === run.color &&
    previous.fontSize === run.fontSize
  ) {
    previous.text += run.text;
    return;
  }

  runs.push(run);
};

const collectRuns = (node: Node, inheritedStyle: Omit<RichTextRun, 'text'>, runs: RichTextRun[]) => {
  if (node.nodeType === Node.TEXT_NODE) {
    pushRun(runs, {
      ...inheritedStyle,
      text: normalizeTextNode(node.textContent || ''),
    });
    return;
  }

  if (!(node instanceof HTMLElement)) return;

  if (node.tagName.toLowerCase() === 'br') {
    pushRun(runs, { ...inheritedStyle, text: '\n' });
    return;
  }

  const nextStyle: Omit<RichTextRun, 'text'> = {
    ...inheritedStyle,
  };

  const tagName = node.tagName.toLowerCase();
  if (tagName === 'strong' || tagName === 'b') nextStyle.bold = true;
  if (tagName === 'u') nextStyle.underline = true;
  if (sanitizeBold(node.style.fontWeight)) nextStyle.bold = true;
  if (sanitizeUnderline(node.style.textDecoration || node.style.textDecorationLine)) nextStyle.underline = true;

  const color = sanitizeColor(node.style.color || node.getAttribute('color'));
  if (color) nextStyle.color = color;

  const fontSize = sanitizeFontSize(node.style.fontSize || node.getAttribute('size'));
  if (fontSize) nextStyle.fontSize = fontSize;

  Array.from(node.childNodes).forEach((child) => collectRuns(child, nextStyle, runs));
};

const hasVisibleText = (runs: RichTextRun[]) => runs.some((run) => run.text.replace(/\s+/g, '').length > 0);

const extractTableRows = (table: HTMLElement) => {
  const directRows: HTMLElement[] = [];

  Array.from(table.children).forEach((child) => {
    const tagName = child.tagName.toLowerCase();
    if (tagName === 'tr' && child instanceof HTMLElement) {
      directRows.push(child);
      return;
    }

    if (tagName === 'thead' || tagName === 'tbody') {
      Array.from(child.children).forEach((row) => {
        if (row instanceof HTMLElement && row.tagName.toLowerCase() === 'tr') {
          directRows.push(row);
        }
      });
    }
  });

  return directRows;
};

const blocksToPlainText = (blocks: RichTextBlock[]): string =>
  blocks
    .map((block) => {
      if (block.type === 'table') {
        const rows = block.rows || [];
        return rows
          .map((row) =>
            row
              .map((cell) => blocksToPlainText(cell.blocks).trim())
              .filter(Boolean)
              .join(' | ')
          )
          .filter(Boolean)
          .join('\n');
      }

      const text = (block.runs || []).map((run) => run.text).join('').replace(/\n+/g, '\n').trim();
      if (!text) return '';
      return block.type === 'bullet' ? `- ${text}` : text;
    })
    .filter(Boolean)
    .join('\n');

export const parseRichTextBlocks = (value: string | undefined): RichTextBlock[] => {
  const sanitized = sanitizeRichText(value);
  if (!sanitized || typeof DOMParser === 'undefined') {
    return value?.trim()
      ? [{ type: 'paragraph', runs: [{ text: value.trim() }] }]
      : [];
  }

  const parsed = new DOMParser().parseFromString(sanitized, 'text/html');
  const blocks: RichTextBlock[] = [];

  Array.from(parsed.body.childNodes).forEach((node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = normalizeTextNode(node.textContent || '').trim();
      if (text) {
        blocks.push({
          type: 'paragraph',
          runs: [{ text }],
        });
      }
      return;
    }

    if (!(node instanceof HTMLElement)) return;

    const tagName = node.tagName.toLowerCase();
    if (tagName === 'table') {
      const rows = extractTableRows(node)
        .map((row) =>
          Array.from(row.children)
            .filter((cell): cell is HTMLElement => cell instanceof HTMLElement && ['td', 'th'].includes(cell.tagName.toLowerCase()))
            .map((cell) => ({
              blocks: parseRichTextBlocks(cell.innerHTML || ''),
              isHeader: cell.tagName.toLowerCase() === 'th',
            }))
        )
        .filter((row) => row.length > 0);

      if (rows.length > 0) {
        blocks.push({
          type: 'table',
          rows,
          align: sanitizeTextAlign(node.style.textAlign || node.getAttribute('align')),
        });
      }
      return;
    }

    if (tagName === 'ul' || tagName === 'ol') {
      const listAlign = sanitizeTextAlign(node.style.textAlign || node.getAttribute('align'));
      Array.from(node.children).forEach((child) => {
        if (!(child instanceof HTMLElement) || child.tagName.toLowerCase() !== 'li') return;
        const runs: RichTextRun[] = [];
        collectRuns(child, {}, runs);
        if (hasVisibleText(runs)) {
          blocks.push({
            type: 'bullet',
            runs,
            align: sanitizeTextAlign(child.style.textAlign || child.getAttribute('align')) || listAlign,
          });
        }
      });
      return;
    }

    const runs: RichTextRun[] = [];
    collectRuns(node, {}, runs);
    if (hasVisibleText(runs)) {
      blocks.push({
        type: 'paragraph',
        runs,
        align: sanitizeTextAlign(node.style.textAlign || node.getAttribute('align')),
      });
    }
  });

  return blocks;
};

export const richTextToPlainText = (value: string | undefined) => {
  const blocks = parseRichTextBlocks(value);
  if (blocks.length === 0) return '';
  return blocksToPlainText(blocks);
};

export const normalizeRichTextValue = (value: string | undefined, fallback?: string) => {
  const rawValue = value && value.trim() ? value : fallback || '';
  const html = sanitizeRichText(rawValue);
  return {
    html,
    plainText: richTextToPlainText(html),
  };
};
