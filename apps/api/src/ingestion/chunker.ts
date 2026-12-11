import type { ParsedPage } from '../providers/types.js';

export interface Chunk {
  chunkIndex: number;
  pageStart: number;
  pageEnd: number;
  sectionPath: string | null;
  kind: 'text' | 'table';
  content: string;
}

export interface ChunkerOptions {
  /** Target max characters for prose chunks (~4 chars/token, so 3200 ~ 800 tokens). */
  maxChars?: number;
  /** Tables up to this size stay in one chunk; larger ones are split by rows. */
  maxTableChars?: number;
  /** Characters of trailing context carried into the next prose chunk. */
  overlapChars?: number;
}

type Block =
  | { type: 'heading'; level: number; text: string }
  | { type: 'table'; lines: string[] }
  | { type: 'text'; text: string };

const TABLE_LINE = /^\s*\|.*\|\s*$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

/** Split one page of markdown into heading / table / paragraph blocks. */
export function toBlocks(markdown: string): Block[] {
  const blocks: Block[] = [];
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let para: string[] = [];
  const flushPara = () => {
    const text = para.join('\n').trim();
    if (text) blocks.push({ type: 'text', text });
    para = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const h = HEADING.exec(line);
    if (h) {
      flushPara();
      blocks.push({ type: 'heading', level: h[1]!.length, text: h[2]!.trim() });
      continue;
    }
    if (TABLE_LINE.test(line)) {
      flushPara();
      const tableLines: string[] = [];
      while (i < lines.length && TABLE_LINE.test(lines[i]!)) tableLines.push(lines[i++]!.trim());
      i--;
      blocks.push({ type: 'table', lines: tableLines });
      continue;
    }
    if (line.trim() === '') {
      flushPara();
      continue;
    }
    para.push(line);
  }
  flushPara();
  return blocks;
}

/** Split long prose on sentence boundaries, hard-splitting pathological run-ons. */
function splitLongText(text: string, maxChars: number): string[] {
  const sentences = text.split(/(?<=[.!?;])\s+/);
  const parts: string[] = [];
  for (const s of sentences) {
    if (s.length <= maxChars) parts.push(s);
    else for (let i = 0; i < s.length; i += maxChars) parts.push(s.slice(i, i + maxChars));
  }
  return parts;
}

/** Split a large table into row groups, repeating the header (+ separator) in each part. */
export function splitTable(lines: string[], maxChars: number): string[] {
  const whole = lines.join('\n');
  if (whole.length <= maxChars) return [whole];
  const hasHeader = lines.length >= 2 && TABLE_SEPARATOR.test(lines[1]!);
  const header = hasHeader ? lines.slice(0, 2) : [];
  const rows = hasHeader ? lines.slice(2) : lines;
  const headerText = header.join('\n');
  const parts: string[] = [];
  let current: string[] = [];
  let size = headerText.length;
  for (const row of rows) {
    if (current.length > 0 && size + row.length + 1 > maxChars) {
      parts.push([...header, ...current].join('\n'));
      current = [];
      size = headerText.length;
    }
    current.push(row);
    size += row.length + 1;
  }
  if (current.length > 0) parts.push([...header, ...current].join('\n'));
  return parts;
}

/**
 * Structure-preserving chunker.
 *  - Chunks never span pages, so every citation maps to an exact page.
 *  - Headings are tracked across pages and stored as `sectionPath` ("Contract > 4. Fees").
 *  - Tables are atomic chunks; oversized tables are split by rows with the header repeated,
 *    so every table chunk remains self-describing.
 *  - Prose is packed up to `maxChars` with a small sentence-level overlap between chunks.
 */
export function chunkPages(pages: ParsedPage[], opts: ChunkerOptions = {}): Chunk[] {
  const maxChars = opts.maxChars ?? 3200;
  const maxTableChars = opts.maxTableChars ?? 6000;
  const overlapChars = opts.overlapChars ?? 300;

  const chunks: Chunk[] = [];
  const headings: { level: number; text: string }[] = [];
  const sectionPath = () => (headings.length ? headings.map((h) => h.text).join(' > ') : null);
  const push = (page: number, kind: Chunk['kind'], content: string) => {
    const trimmed = content.trim();
    if (!trimmed) return;
    chunks.push({ chunkIndex: chunks.length, pageStart: page, pageEnd: page, sectionPath: sectionPath(), kind, content: trimmed });
  };

  for (const page of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    let buffer = '';
    let bufferHasNew = false;
    const flush = () => {
      if (bufferHasNew) push(page.pageNumber, 'text', buffer);
      buffer = '';
      bufferHasNew = false;
    };
    const append = (piece: string) => {
      if (buffer && buffer.length + piece.length + 2 > maxChars) {
        const tail = buffer.length > overlapChars ? buffer.slice(-overlapChars) : '';
        flush();
        const sentenceStart = tail.search(/(?<=[.!?;])\s+\S/);
        buffer = sentenceStart >= 0 ? tail.slice(sentenceStart).trim() : '';
      }
      buffer = buffer ? `${buffer}\n\n${piece}` : piece;
      bufferHasNew = true;
    };

    for (const block of toBlocks(page.markdown)) {
      if (block.type === 'heading') {
        flush();
        while (headings.length && headings[headings.length - 1]!.level >= block.level) headings.pop();
        headings.push({ level: block.level, text: block.text.slice(0, 200) });
        continue;
      }
      if (block.type === 'table') {
        flush();
        for (const part of splitTable(block.lines, maxTableChars)) push(page.pageNumber, 'table', part);
        continue;
      }
      if (block.text.length > maxChars) {
        for (const piece of splitLongText(block.text, maxChars)) append(piece);
      } else {
        append(block.text);
      }
    }
    flush();
  }
  return chunks;
}

/** Text that is embedded: chunk content plus its document/section context. */
export function embeddingText(documentTitle: string, chunk: Pick<Chunk, 'sectionPath' | 'content'>): string {
  return [`Document: ${documentTitle}`, chunk.sectionPath ? `Section: ${chunk.sectionPath}` : null, chunk.content]
    .filter(Boolean)
    .join('\n');
}
