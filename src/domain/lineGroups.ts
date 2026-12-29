// Groups of lines in a quote or an invoice (F39): consecutive lines with the same title, for example "Material" and
// "Arbeitslohn". A group is nothing but the title on its lines; its number, the numbers of its lines and its sum follow
// from the order of the lines. It never changes an amount or the VAT.

import { lineTotal, type DocumentLine, type GroupDraft, type LineDraft } from './document';
import { sum, type Cents } from './money';

export interface NumberedLine<L> {
  line: L;
  /** The index in the lines of the document */
  index: number;
  /** "2.1" in a group, "3" without one */
  pos: string;
}

export interface LineBlock<L> {
  /** What `groupOf` says for these lines; null for lines without a group */
  group: string | null;
  /** The number of the group; empty for lines without one, which are numbered one by one */
  pos: string;
  lines: NumberedLine<L>[];
}

/** The lines in runs of the same group, with their numbers: a group and a line without one are counted together */
export function lineBlocks<L>(lines: readonly L[], groupOf: (line: L) => string | null): LineBlock<L>[] {
  const blocks: LineBlock<L>[] = [];
  let count = 0;
  lines.forEach((line, index) => {
    const group = groupOf(line);
    let block = blocks.at(-1);
    if (!block || block.group !== group) {
      block = { group, pos: group === null ? '' : String(++count), lines: [] };
      blocks.push(block);
    }
    block.lines.push({ line, index, pos: group === null ? String(++count) : `${block.pos}.${block.lines.length + 1}` });
  });
  return blocks;
}

/** The lines of a document in their groups, by title */
export const documentBlocks = (lines: readonly DocumentLine[]): LineBlock<DocumentLine>[] => lineBlocks(lines, (l) => l.group || null);
/** The lines of a draft in their groups, by key: a title that is still empty is a group too */
export const draftBlocks = (lines: readonly LineDraft[]): LineBlock<LineDraft>[] => lineBlocks(lines, (l) => l.group?.key ?? null);

/** The net sum of a block, after the discounts of its lines */
export const blockTotal = (block: LineBlock<DocumentLine>): Cents => sum(block.lines.map((l) => lineTotal(l.line)));

export interface GroupSum {
  /** Both empty for the lines without a group, which are summed in one row at the end */
  pos: string;
  title: string;
  total: Cents;
}

/** The sum of every group in order, then of the lines without one. The sums add up to the lines; none without groups. */
export function groupSummary(lines: readonly DocumentLine[]): GroupSum[] {
  const blocks = documentBlocks(lines);
  const groups = blocks.flatMap((b): GroupSum[] => (b.group === null ? [] : [{ pos: b.pos, title: b.group, total: blockTotal(b) }]));
  const loose = blocks.filter((b) => b.group === null);
  if (groups.length === 0 || loose.length === 0) return groups;
  return [...groups, { pos: '', title: '', total: sum(loose.map(blockTotal)) }];
}

/* ---------- Editing ---------- */

/** Moves a line by one place. At the border of its group it goes over into the group next to it and keeps its place. */
export function moveLine(lines: readonly LineDraft[], index: number, by: -1 | 1): LineDraft[] {
  const next = [...lines];
  const line = next[index];
  const neighbour = next[index + by];
  if (!line || !neighbour) return next;
  if (line.group?.key !== neighbour.group?.key) {
    next[index] = { ...line, group: neighbour.group };
  } else {
    next[index] = neighbour;
    next[index + by] = line;
  }
  return next;
}

/** Moves a group with all its lines past the block next to it */
export function moveBlock(lines: readonly LineDraft[], block: number, by: -1 | 1): LineDraft[] {
  const blocks = draftBlocks(lines);
  const moved = blocks[block];
  const neighbour = blocks[block + by];
  if (!moved || !neighbour) return [...lines];
  blocks[block] = neighbour;
  blocks[block + by] = moved;
  return blocks.flatMap((b) => b.lines.map((l) => l.line));
}

const withGroup = (lines: readonly LineDraft[], key: string, group: GroupDraft | null): LineDraft[] => lines.map((l) => (l.group?.key === key ? { ...l, group } : l));

export const renameGroup = (lines: readonly LineDraft[], key: string, title: string): LineDraft[] => withGroup(lines, key, { key, title });

/** Dissolves a group; its lines stay where they are */
export const ungroup = (lines: readonly LineDraft[], key: string): LineDraft[] => withGroup(lines, key, null);

/** Makes a group of the lines of a block that has none */
export function groupLoose(lines: readonly LineDraft[], block: number, group: GroupDraft): LineDraft[] {
  const indexes = new Set(draftBlocks(lines)[block]?.lines.map((l) => l.index));
  return lines.map((l, i) => (indexes.has(i) ? { ...l, group } : l));
}
