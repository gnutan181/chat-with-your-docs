import { describe, expect, it } from 'vitest';
import { chunkPages, embeddingText, splitTable, toBlocks } from '../src/ingestion/chunker.js';

const table = [
  '| Plan | Price | Seats |',
  '| --- | ---: | --- |',
  '| Basic | $10 | 1 |',
  '| Pro | $25 | 5 |',
];

describe('chunker', () => {
  it('parses headings, tables and paragraphs into blocks', () => {
    const blocks = toBlocks(['# Pricing', '', 'Intro text.', '', ...table, '', 'After table.'].join('\n'));
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'text', 'table', 'text']);
  });

  it('keeps a table as one atomic chunk with its section path and exact page', () => {
    const chunks = chunkPages([
      { pageNumber: 1, markdown: '# Contract\n\nPreamble paragraph.' },
      { pageNumber: 2, markdown: ['## 4. Fees', '', 'The fees are:', '', ...table, '', 'Fees are payable monthly.'].join('\n') },
    ]);
    const tableChunk = chunks.find((c) => c.kind === 'table')!;
    expect(tableChunk.content).toBe(table.join('\n'));
    expect(tableChunk.pageStart).toBe(2);
    expect(tableChunk.pageEnd).toBe(2);
    expect(tableChunk.sectionPath).toBe('Contract > 4. Fees');
    // Prose before and after the table stays in separate text chunks, never mixed into it.
    expect(chunks.filter((c) => c.kind === 'text').map((c) => c.content)).toEqual([
      'Preamble paragraph.',
      'The fees are:',
      'Fees are payable monthly.',
    ]);
  });

  it('splits huge tables by rows and repeats the header in every part', () => {
    const rows = Array.from({ length: 200 }, (_, i) => `| Item ${i} | ${i * 3} | note ${i} |`);
    const parts = splitTable(['| Item | Qty | Note |', '|---|---|---|', ...rows], 1000);
    expect(parts.length).toBeGreaterThan(3);
    for (const part of parts) {
      const lines = part.split('\n');
      expect(lines[0]).toBe('| Item | Qty | Note |');
      expect(lines[1]).toBe('|---|---|---|');
      expect(part.length).toBeLessThanOrEqual(1100);
    }
    // No row lost or duplicated.
    const dataRows = parts.flatMap((p) => p.split('\n').slice(2));
    expect(dataRows).toEqual(rows);
  });

  it('never creates chunks that span pages', () => {
    const pages = Array.from({ length: 5 }, (_, i) => ({ pageNumber: i + 1, markdown: `Page ${i + 1} text. `.repeat(50) }));
    const chunks = chunkPages(pages, { maxChars: 400 });
    for (const c of chunks) expect(c.pageStart).toBe(c.pageEnd);
    expect(new Set(chunks.map((c) => c.pageStart))).toEqual(new Set([1, 2, 3, 4, 5]));
  });

  it('packs long prose under the size limit with sentence overlap', () => {
    const sentences = Array.from({ length: 60 }, (_, i) => `Sentence number ${i} explains clause ${i}.`);
    const chunks = chunkPages([{ pageNumber: 1, markdown: sentences.join(' ') }], { maxChars: 500, overlapChars: 120 });
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) expect(c.content.length).toBeLessThanOrEqual(500 + 120 + 2);
    for (const s of sentences) expect(chunks.some((c) => c.content.includes(s))).toBe(true);
    // Consecutive chunks share overlapping context.
    const lastOfFirst = chunks[0]!.content.split(/(?<=\.)\s+/).pop()!;
    expect(chunks[1]!.content).toContain(lastOfFirst);
    expect(chunks[1]!.content.indexOf(lastOfFirst)).toBeLessThan(150);
  });

  it('resets nested headings correctly across pages', () => {
    const chunks = chunkPages([
      { pageNumber: 1, markdown: '# A\n## A.1\nText one.' },
      { pageNumber: 2, markdown: '# B\nText two.' },
    ]);
    expect(chunks.map((c) => c.sectionPath)).toEqual(['A > A.1', 'B']);
  });

  it('skips empty pages and numbers chunks sequentially', () => {
    const chunks = chunkPages([
      { pageNumber: 1, markdown: '' },
      { pageNumber: 2, markdown: 'Hello.' },
      { pageNumber: 3, markdown: 'World.' },
    ]);
    expect(chunks.map((c) => [c.chunkIndex, c.pageStart])).toEqual([[0, 2], [1, 3]]);
  });

  it('embeds chunk text with document and section context', () => {
    expect(embeddingText('Lease', { sectionPath: '4. Rent', content: 'Rent is $900.' })).toBe(
      'Document: Lease\nSection: 4. Rent\nRent is $900.',
    );
  });
});
