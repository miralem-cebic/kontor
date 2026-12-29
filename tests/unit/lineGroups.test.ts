import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { eInvoiceWith } from '../../src/app/eInvoice';
import { makeContact, makeInvoice, makeQuote } from '../../src/data/schema';
import { NO_DISCOUNT } from '../../src/domain/discount';
import { documentTotals, draftsFromLines, emptyLineDraft, type LineDraft } from '../../src/domain/document';
import { cancellationContent, emptyInvoiceDraft, invoiceDraftFromQuote, readInvoice } from '../../src/domain/invoice';
import { groupLoose, groupSummary, lineBlocks, moveBlock, moveLine, renameGroup, ungroup } from '../../src/domain/lineGroups';
import { basisPoints, cents, quantity, sum } from '../../src/domain/money';
import { draftFromQuote, emptyQuoteDraft, quoteDraftFromCopy, readQuote, type QuoteDraft } from '../../src/domain/quote';
import { lineChanges } from '../../src/domain/quoteVersions';
import { documentContent } from '../../src/pdf/content';
import { layoutDocument, MM, type Metrics, type TextItem } from '../../src/pdf/layout';
import { issuedInvoice } from '../fixtures/einvoice/cases';
import { fcParams, sampleCompany, sampleContact, sampleInvoice, sampleLine, sampleQuote } from './fixtures';

// Line groups (F39): the lines of a quote or an invoice under a title, with a sum per group and a summary at the end.

let seq = 0;
const key = () => `k${++seq}`;
const one = (name: string, group: string, price = 10_000, over: Parameters<typeof sampleLine>[0] = {}) => sampleLine({ name, group, quantity: quantity(1000), unitPrice: cents(price), ...over });
const lines = [one('Kabel', 'Material', 12_345), one('Rohr', 'Material', 30_000), one('Monteur', 'Arbeitslohn', 150_000), one('Messung', 'Sonstiges', 9_900)];

const draftLine = (name: string, group: LineDraft['group'] = null): LineDraft => ({ ...emptyLineDraft(key()), name, unitPrice: '10', group });
const quoteDraft = (over: Partial<QuoteDraft> = {}): QuoteDraft => ({ ...emptyQuoteDraft('2026-10-22'), customerId: 'c1', ...over });
const names = (ls: readonly LineDraft[]) => ls.map((l) => `${l.group?.title ?? '-'}/${l.name}`);

describe('lineBlocks', () => {
  const titleOf = (l: { group: string }) => l.group || null;

  it('without groups every line has its number, as before', () => {
    const blocks = lineBlocks([one('a', ''), one('b', '')], titleOf);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ group: null, pos: '' });
    expect(blocks[0]?.lines.map((l) => l.pos)).toEqual(['1', '2']);
  });

  it('numbers the groups and the lines in them; a line without a group counts like a group', () => {
    const blocks = lineBlocks([one('a', ''), ...lines, one('z', '')], titleOf);
    expect(blocks.map((b) => [b.group, b.pos, b.lines.map((l) => l.pos).join(' ')])).toEqual([
      [null, '', '1'],
      ['Material', '2', '2.1 2.2'],
      ['Arbeitslohn', '3', '3.1'],
      ['Sonstiges', '4', '4.1'],
      [null, '', '5'],
    ]);
    expect(blocks.flatMap((b) => b.lines.map((l) => l.index))).toEqual([0, 1, 2, 3, 4, 5]);
  });
});

describe('sums of the groups', () => {
  it('sums every group and lists the lines without a group as the rest', () => {
    expect(groupSummary(lines)).toEqual([
      { pos: '1', title: 'Material', total: 42_345 },
      { pos: '2', title: 'Arbeitslohn', total: 150_000 },
      { pos: '3', title: 'Sonstiges', total: 9_900 },
    ]);
    expect(groupSummary([one('a', ''), ...lines, one('z', '')]).at(-1)).toEqual({ pos: '', title: '', total: 20_000 });
    expect(groupSummary([one('a', '')])).toEqual([]);
  });

  it('the summary adds up to the lines, whatever the discounts, and subtotal less discount is the net amount', () => {
    const line = fc.record({ group: fc.constantFrom('', 'A', 'B'), price: fc.integer({ min: 0, max: 100_000 }), rate: fc.integer({ min: 1, max: 10_000 }) });
    fc.assert(
      fc.property(fc.array(line, { minLength: 1, maxLength: 12 }), fc.integer({ min: 1, max: 10_000 }), (raw, rate) => {
        const ls = raw.map((r) => one('x', r.group, r.price, { discount: { kind: 'percent', rate: basisPoints(r.rate) } }));
        const t = documentTotals(ls, false, { kind: 'percent', rate: basisPoints(rate) });
        expect(t.subtotal - t.discount).toBe(t.net);
        if (ls.some((l) => l.group)) expect(sum(groupSummary(ls).map((g) => g.total))).toBe(t.subtotal);
      }),
      fcParams,
    );
  });

  it('in a document with groups a line discount is part of the group sums, not a row of its own', () => {
    const ls = [one('a', 'A', 10_000, { discount: { kind: 'percent', rate: basisPoints(1000) } })];
    expect(documentTotals(ls, false, NO_DISCOUNT)).toMatchObject({ subtotal: 9_000, discount: 0, net: 9_000 });
  });
});

describe('groups in the drafts', () => {
  it('a quote reads back with its groups and the choice to show only their sums', () => {
    const q = sampleQuote({ lines, groupTotalsOnly: true });
    const r = readQuote(draftFromQuote('c1', q, 'de', key), 'de', false);
    expect(r.ok && r.value.content).toEqual(q);
    expect(quoteDraftFromCopy('c1', q, '2026-12-01', 'de', key).groupTotalsOnly).toBe(true);
  });

  it('two groups with the same title apart from each other stay two groups', () => {
    const d = draftsFromLines([one('a', 'A'), one('b', 'B'), one('c', 'A')], 'de', key);
    expect(new Set(d.map((l) => l.group?.key)).size).toBe(3);
  });

  it('a group needs a title, reported once at its first line', () => {
    const g = { key: 'g', title: '  ' };
    const r = readQuote(quoteDraft({ lines: [draftLine('x'), draftLine('a', g), draftLine('b', g)] }), 'de', false);
    expect(r.ok ? [] : r.error).toEqual([{ field: 'line.1.group', problem: 'required' }]);
  });

  it('the title is trimmed and has a limit', () => {
    const read = (title: string) => readQuote(quoteDraft({ lines: [draftLine('a', { key: 'g', title })] }), 'de', false);
    const ok = read('  Material ');
    expect(ok.ok && ok.value.content.lines[0]?.group).toBe('Material');
    const long = read('x'.repeat(201));
    expect(long.ok ? [] : long.error).toEqual([{ field: 'line.0.group', problem: 'tooLong' }]);
  });

  it('an invoice made from a quote and its cancellation keep the groups', () => {
    const d = invoiceDraftFromQuote({ ...emptyInvoiceDraft('2026-11-04', 'account-1', 14), customerId: 'c1' }, sampleQuote({ lines }), 'de', key);
    const r = readInvoice(d, 'de', false);
    if (!r.ok) throw new Error('not readable');
    expect(r.value.content.lines).toEqual(lines);
    expect(cancellationContent(r.value.content, '2026-11-05').lines.map((l) => l.group)).toEqual(lines.map((l) => l.group));
  });
});

describe('editing groups', () => {
  const A = { key: 'a', title: 'A' };
  const B = { key: 'b', title: 'B' };
  const start = () => [draftLine('1', A), draftLine('2', A), draftLine('3', B)];

  it('a line moves within its group, and at its border into the next one', () => {
    expect(names(moveLine(start(), 0, 1))).toEqual(['A/2', 'A/1', 'B/3']);
    expect(names(moveLine(start(), 1, 1))).toEqual(['A/1', 'B/2', 'B/3']);
    expect(names(moveLine(start(), 2, -1))).toEqual(['A/1', 'A/2', 'A/3']);
    expect(names(moveLine(start(), 0, -1))).toEqual(['A/1', 'A/2', 'B/3']);
    expect(names(moveLine(start(), 2, 1))).toEqual(['A/1', 'A/2', 'B/3']);
  });

  it('a group moves with its lines, is renamed, and dissolved without losing a line', () => {
    expect(names(moveBlock(start(), 0, 1))).toEqual(['B/3', 'A/1', 'A/2']);
    expect(names(moveBlock(start(), 0, -1))).toEqual(['A/1', 'A/2', 'B/3']);
    expect(names(renameGroup(start(), 'a', 'Neu'))).toEqual(['Neu/1', 'Neu/2', 'B/3']);
    expect(names(ungroup(start(), 'a'))).toEqual(['-/1', '-/2', 'B/3']);
  });

  it('the lines without a group become one', () => {
    const next = groupLoose([draftLine('1'), draftLine('2'), draftLine('3', B)], 0, { key: 'n', title: '' });
    expect(names(next)).toEqual(['/1', '/2', 'B/3']);
  });
});

describe('versions of a quote', () => {
  it('a line that moves to another group is a change', () => {
    expect(lineChanges([one('a', 'A')], [one('a', 'B')])).toMatchObject([{ kind: 'changed', fields: ['group'] }]);
  });

  it('lines of the same name are matched within their group first', () => {
    const before = [one('Kleinmaterial', 'A', 100), one('Kleinmaterial', 'B', 200)];
    expect(lineChanges(before, [one('Kleinmaterial', 'B', 200)])).toMatchObject([{ kind: 'removed', line: { group: 'A' } }]);
  });
});

/* ---------- On paper ---------- */

const company = sampleCompany();
const customer = makeContact(sampleContact());
const account = company.bank.accounts[0] ?? null;
const metrics: Metrics = { width: (text, _font, size) => [...text].length * size * 0.5 };
const quoteContent = (over: Parameters<typeof sampleQuote>[0] = {}) =>
  documentContent({ company, document: makeQuote(customer.id, sampleQuote({ lines, ...over })), customer, account, organiser: null, lang: 'de', number: null });

describe('the PDF', () => {
  it('has the numbers, titles and sums of the groups and the summary', () => {
    const { table } = quoteContent();
    expect(table.rows.map((r) => r.pos)).toEqual(['1.1', '1.2', '2.1', '3.1']);
    expect(table.groups).toEqual([
      { from: 0, to: 1, pos: '1', title: 'Material', totalLabel: 'Summe 1 Material', total: '423,45 €' },
      { from: 2, to: 2, pos: '2', title: 'Arbeitslohn', totalLabel: 'Summe 2 Arbeitslohn', total: '1.500,00 €' },
      { from: 3, to: 3, pos: '3', title: 'Sonstiges', totalLabel: 'Summe 3 Sonstiges', total: '99,00 €' },
    ]);
    expect(table.summary).toEqual({
      heading: 'Zusammenstellung',
      rows: [
        { pos: '1', title: 'Material', total: '423,45 €' },
        { pos: '2', title: 'Arbeitslohn', total: '1.500,00 €' },
        { pos: '3', title: 'Sonstiges', total: '99,00 €' },
      ],
    });
  });

  it('names the lines without a group in the summary, and needs no summary for a single group', () => {
    expect(quoteContent({ lines: [one('a', 'A'), one('b', '')] }).table.summary?.rows.at(-1)).toEqual({ pos: '', title: 'Weitere Positionen', total: '100,00 €' });
    expect(quoteContent({ lines: [one('a', 'A')] }).table.summary).toBeNull();
    expect(quoteContent({ lines: [one('a', '')] }).table).toMatchObject({ groups: [], summary: null });
  });

  it('a quote can show only the sums of its groups; a line without a group keeps its price', () => {
    const { rows } = quoteContent({ groupTotalsOnly: true, lines: [...lines, one('z', '')] }).table;
    expect(rows.map((r) => [r.price, r.total])).toEqual([...lines.map(() => ['', '']), ['100,00 €', '100,00 €']]);
  });

  it('an invoice shows the groups and every price', () => {
    const c = documentContent({ company, document: makeInvoice(customer.id, company.bank.defaultAccountId, sampleInvoice({ lines }), null), customer, account, organiser: null, lang: 'en', number: null });
    expect(c.table.groups[0]?.totalLabel).toBe('Subtotal 1 Material');
    expect(c.table.rows.every((r) => r.price && r.total)).toBe(true);
  });

  it('over several pages a title stays with its first line, a sum with its last, and the summary with the totals', () => {
    for (let n = 1; n <= 45; n++) {
      const many = [...Array.from({ length: n }, (_, i) => one(`Zeile ${i + 1}`, 'Erste Gruppe')), one('Letzte A', 'Zweite Gruppe'), one('Letzte B', 'Zweite Gruppe')];
      const layout = layoutDocument(quoteContent({ lines: many }), metrics, { logo: false });
      const pageOf = (text: string, last = false) => {
        const on = layout.pages.flatMap((p, i) => (p.items.some((it) => it.kind === 'text' && it.text === text) ? [i] : []));
        return last ? on.at(-1) : on[0];
      };
      expect(pageOf('Zweite Gruppe'), `${n} lines`).toBe(pageOf('Letzte A'));
      expect(pageOf(`Summe 1 Erste Gruppe`), `${n} lines`).toBe(pageOf(`Zeile ${n}`));
      expect(pageOf('Summe 2 Zweite Gruppe'), `${n} lines`).toBe(pageOf('Letzte B'));
      expect(pageOf('Zusammenstellung'), `${n} lines`).toBe(pageOf('Gesamtbetrag'));
      const top = Math.max(...layout.pages.flatMap((p) => p.items.filter((i): i is TextItem => i.kind === 'text' && i.tone === 'text').map((i) => i.y)));
      expect(top).toBeLessThan(297 * MM);
    }
  });

  it('a group of more lines than fit in the number column keeps the number out of the name', () => {
    const many = Array.from({ length: 120 }, (_, i) => one(`Zeile ${i + 1}`, 'G'));
    const items = layoutDocument(quoteContent({ lines: many }), metrics, { logo: false }).pages.flatMap((p) => p.items).filter((i): i is TextItem => i.kind === 'text');
    const pos = items.find((i) => i.text === '1.120');
    const name = items.find((i) => i.text === 'Zeile 120');
    expect((pos?.x ?? 0) + metrics.width('1.120', 'regular', 9)).toBeLessThan(name?.x ?? 0);
  });
});

describe('the e-invoice', () => {
  it('has the number of every line and its group as a note', () => {
    const inv = issuedInvoice({ lines: [one('a', 'Material'), one('b', '')] });
    const r = eInvoiceWith(inv, inv.issued);
    if (!r.ok) throw new Error(r.error.join(', '));
    expect(r.value.lines.map((l) => [l.id, l.note])).toEqual([['1.1', 'Material'], ['2', '']]);
  });
});
