import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { NO_DISCOUNT } from '../../src/domain/discount';
import { documentTotals, emptyLineDraft, hasNegativeRate, type LineDraft } from '../../src/domain/document';
import {
  byInvoiceDate,
  cancellationContent,
  customerDefaults,
  draftDueDate,
  draftFromInvoice,
  dueDate,
  emptyInvoiceDraft,
  invoiceDraftFromCopy,
  invoiceDraftFromQuote,
  invoiceMatches,
  invoiceTotals,
  issueProblems,
  readInvoice,
  smallBusinessRefusalOf,
  SMALL_AMOUNT_LIMIT,
  TAX_TREATMENTS,
  taxTreatmentHint,
  vatNote,
  type InvoiceDraft,
  type IssueFacts,
} from '../../src/domain/invoice';
import { basisPoints, cents, quantity } from '../../src/domain/money';
import { UNITS } from '../../src/domain/units';
import { VAT_RATES } from '../../src/domain/vat';
import { fcParams, sampleContact, sampleInvoice, sampleQuote } from './fixtures';

let seq = 0;
const key = () => `k${++seq}`;
const problems = (r: ReturnType<typeof readInvoice>) => (r.ok ? [] : r.error.map((e) => `${e.field}:${e.problem}`));
const line = (over: Partial<LineDraft> = {}): LineDraft => ({ ...emptyLineDraft(key()), name: 'Webdesign', quantity: '2', unitPrice: '85', ...over });
const draft = (over: Partial<InvoiceDraft> = {}): InvoiceDraft => ({ ...emptyInvoiceDraft('2026-10-31', 'account-1', 14), customerId: 'c1', ...over });

describe('readInvoice', () => {
  it('needs a customer and an account; lines may still be missing', () => {
    expect(problems(readInvoice(emptyInvoiceDraft('2026-10-31', '', 14), 'de', false))).toEqual(['customerId:required', 'accountId:required']);
    const r = readInvoice(draft({ subject: ' Relaunch ', orderReference: ' PO-1 ' }), 'de', false);
    expect(r.ok && r.value).toEqual({
      customerId: 'c1',
      accountId: 'account-1',
      organiserId: null,
      content: {
        date: '2026-10-31',
        service: { kind: 'date', date: '2026-10-31' },
        serviceTime: null,
        serviceLocation: '',
        ticketNumber: '',
        participant: '',
        paymentTermDays: 14,
        taxTreatment: 'standard',
        orderReference: 'PO-1',
        leitwegId: '',
        subject: 'Relaunch',
        introText: '',
        closingText: '',
        lines: [],
        discount: NO_DISCOUNT,
      },
    });
  });

  it('a new invoice starts with today as the date of service, the company term and the default account', () => {
    expect(emptyInvoiceDraft('2026-12-15', 'a1', 30)).toMatchObject({ date: '2026-12-15', serviceKind: 'date', serviceDate: '2026-12-15', paymentTermDays: '30', accountId: 'a1', taxTreatment: 'standard' });
  });

  it('checks the dates of the invoice and of the service', () => {
    expect(problems(readInvoice(draft({ date: '2026-02-30', serviceDate: '' }), 'de', false))).toEqual(['date:date', 'serviceDate:date']);
    const period = (serviceStart: string, serviceEnd: string) => problems(readInvoice(draft({ serviceKind: 'period', serviceStart, serviceEnd }), 'de', false));
    expect(period('', '')).toEqual(['serviceStart:date', 'serviceEnd:date']);
    expect(period('2026-10-31', '2026-10-01')).toEqual(['serviceEnd:periodEnd']);
    expect(period('2026-10-01', '2026-10-01')).toEqual([]);
    // the date of service of the other kind is not checked
    const r = readInvoice(draft({ serviceKind: 'period', serviceDate: 'x', serviceStart: '2026-10-01', serviceEnd: '2026-10-31' }), 'de', false);
    expect(r.ok && r.value.content.service).toEqual({ kind: 'period', start: '2026-10-01', end: '2026-10-31' });
  });

  it('reads the time and the place of the service, the ticket and the participant of an event (F32)', () => {
    const r = readInvoice(draft({ serviceStartTime: '09:00', serviceEndTime: '16:00', serviceLocation: ' Wertheim ', ticketNumber: ' T-4711 ', participant: ' Max Muster ' }), 'de', false);
    expect(r.ok && r.value.content).toMatchObject({ serviceTime: { start: '09:00', end: '16:00' }, serviceLocation: 'Wertheim', ticketNumber: 'T-4711', participant: 'Max Muster' });
    const startOnly = readInvoice(draft({ serviceStartTime: '19:30' }), 'de', false);
    expect(startOnly.ok && startOnly.value.content.serviceTime).toEqual({ start: '19:30', end: '' });
    // a service without a time has none, as before
    const none = readInvoice(draft(), 'de', false);
    expect(none.ok && none.value.content.serviceTime).toBeNull();
  });

  it('checks the times: an end needs a start, and on one day the end comes after the start', () => {
    expect(problems(readInvoice(draft({ serviceEndTime: '16:00' }), 'de', false))).toEqual(['serviceStartTime:required']);
    expect(problems(readInvoice(draft({ serviceStartTime: '25:00', serviceEndTime: '9' }), 'de', false))).toEqual(['serviceStartTime:time', 'serviceEndTime:time']);
    expect(problems(readInvoice(draft({ serviceStartTime: '16:00', serviceEndTime: '09:00' }), 'de', false))).toEqual(['serviceEndTime:timeEnd']);
    expect(problems(readInvoice(draft({ serviceStartTime: '09:00', serviceEndTime: '09:00' }), 'de', false))).toEqual(['serviceEndTime:timeEnd']);
    const period = (serviceStart: string, serviceEnd: string) =>
      problems(readInvoice(draft({ serviceKind: 'period', serviceStart, serviceEnd, serviceStartTime: '16:00', serviceEndTime: '09:00' }), 'de', false));
    // over several days the end time is on the last day, so it may be earlier in the day than the start
    expect(period('2026-11-26', '2026-11-27')).toEqual([]);
    expect(period('2026-11-26', '2026-11-26')).toEqual(['serviceEndTime:timeEnd']);
  });

  it('limits the place, the ticket number and the participant', () => {
    expect(problems(readInvoice(draft({ serviceLocation: 'x'.repeat(201), ticketNumber: 'x'.repeat(61), participant: 'x'.repeat(201) }), 'de', false))).toEqual([
      'serviceLocation:tooLong',
      'ticketNumber:tooLong',
      'participant:tooLong',
    ]);
  });

  it('an organiser is optional: the chosen contact, or none (F33)', () => {
    const r = readInvoice(draft({ organiserId: 'o1' }), 'de', false);
    expect(r.ok && r.value.organiserId).toBe('o1');
    const none = readInvoice(draft({ organiserId: '' }), 'de', false);
    expect(none.ok && none.value.organiserId).toBeNull();
  });

  it('checks the payment term, the order number and the Leitweg-ID', () => {
    expect(problems(readInvoice(draft({ paymentTermDays: '366' }), 'de', false))).toEqual(['paymentTermDays:paymentTerm']);
    expect(problems(readInvoice(draft({ paymentTermDays: '' }), 'de', false))).toEqual(['paymentTermDays:paymentTerm']);
    expect(problems(readInvoice(draft({ orderReference: 'x'.repeat(101) }), 'de', false))).toEqual(['orderReference:tooLong']);
    expect(problems(readInvoice(draft({ leitwegId: 'Amt Köln' }), 'de', false))).toEqual(['leitwegId:leitwegId']);
    const r = readInvoice(draft({ paymentTermDays: '0', leitwegId: ' 04011000-12345-34 ' }), 'de', false);
    expect(r.ok && [r.value.content.paymentTermDays, r.value.content.leitwegId]).toEqual([0, '04011000-12345-34']);
  });

  it('a small business chooses only between no VAT and a service not taxable in Germany', () => {
    const r = readInvoice(draft({ taxTreatment: 'reverseCharge' }), 'de', true);
    expect(r.ok && r.value.content.taxTreatment).toBe('standard');
  });

  it('without VAT a deduction may use up lines of another rate', () => {
    const lines = [line(), line({ name: 'Rabatt', quantity: '-1', unitPrice: '100', vatRate: basisPoints(700) })];
    expect(problems(readInvoice(draft({ lines }), 'de', false))).toEqual(['lines:negativeTotal']);
    expect(problems(readInvoice(draft({ lines, taxTreatment: 'reverseCharge' }), 'de', false))).toEqual([]);
    expect(problems(readInvoice(draft({ lines, taxTreatment: 'intraCommunitySupply' }), 'de', false))).toEqual([]);
    expect(problems(readInvoice(draft({ lines, taxTreatment: 'notTaxable' }), 'de', false))).toEqual([]);
  });

  it('names the line and the field of an error', () => {
    expect(problems(readInvoice(draft({ lines: [line(), line({ name: '', unitPrice: 'x' })] }), 'de', false))).toEqual(['line.1.name:required', 'line.1.unitPrice:price']);
  });
});

describe('totals and due date', () => {
  it('VAT per rate with standard VAT; none for reverse charge, an intra-community supply, a service not taxable in Germany or a small business', () => {
    const inv = sampleInvoice();
    expect(invoiceTotals(inv, false)).toEqual(documentTotals(inv.lines, false, inv.discount));
    expect(invoiceTotals(inv, false).tax).toBe(22288);
    for (const taxTreatment of ['reverseCharge', 'intraCommunitySupply', 'notTaxable'] as const) {
      expect(invoiceTotals({ ...inv, taxTreatment }, false)).toMatchObject({ net: 136250, tax: 0, gross: 136250 });
    }
    expect(invoiceTotals(inv, true)).toMatchObject({ tax: 0, gross: 136250 });
  });

  it('the note that explains why there is no VAT', () => {
    expect(TAX_TREATMENTS.map((v) => vatNote(v, false))).toEqual([null, 'reverseCharge', 'intraCommunitySupply', 'notTaxable']);
    expect(TAX_TREATMENTS.map((v) => vatNote(v, true))).toEqual(['smallBusiness', 'smallBusiness', 'smallBusiness', 'notTaxable']);
  });

  it('a hint when the tax treatment does not fit where the customer is', () => {
    expect(['DE', 'AT', 'US', null].map((c) => taxTreatmentHint('standard', c))).toEqual([null, 'customerAbroad', 'customerAbroad', null]);
    expect(['DE', 'AT', 'US', 'CH', null].map((c) => taxTreatmentHint('notTaxable', c))).toEqual(['customerInGermany', 'customerInEu', null, null, null]);
    expect(['DE', 'AT', 'US'].map((c) => taxTreatmentHint('reverseCharge', c))).toEqual([null, null, null]);
    expect(['DE', 'AT', 'US'].map((c) => taxTreatmentHint('intraCommunitySupply', c))).toEqual([null, null, null]);
  });

  it('the due date follows from the date and the payment term', () => {
    expect(dueDate(sampleInvoice())).toBe('2026-11-14');
    expect(dueDate(sampleInvoice({ paymentTermDays: 0 }))).toBe('2026-10-31');
    expect(draftDueDate({ date: '2026-12-20', paymentTermDays: '14' })).toBe('2027-01-03');
    expect([draftDueDate({ date: '2026-12-20', paymentTermDays: '' }), draftDueDate({ date: '2026-12-20', paymentTermDays: '366' }), draftDueDate({ date: '', paymentTermDays: '14' })]).toEqual([null, null, null]);
  });
});

describe('defaults', () => {
  it('a customer brings its payment term, order number and Leitweg-ID; without a term the company default applies', () => {
    expect(customerDefaults(sampleContact(), 14)).toEqual({ paymentTermDays: '30', orderReference: 'PO-4711', leitwegId: '' });
    expect(customerDefaults(sampleContact({ paymentTermDays: null, leitwegId: '04011000-12345-34' }), 14)).toEqual({
      paymentTermDays: '14',
      orderReference: 'PO-4711',
      leitwegId: '04011000-12345-34',
    });
  });

  it('an invoice from a quote takes over its subject and lines, not its texts', () => {
    const quote = sampleQuote({ closingText: 'Gültig 30 Tage.' });
    const d = invoiceDraftFromQuote(draft({ customerId: 'c7' }), quote, 'de', key);
    expect(d).toMatchObject({ customerId: 'c7', date: '2026-10-31', subject: 'Website-Relaunch', introText: '', closingText: '' });
    expect(d.lines.map((l) => [l.name, l.quantity, l.unitPrice, l.vatRate])).toEqual([
      ['Webdesign', '12,5', '85,00', 1900],
      ['Lektorat', '1', '300,00', 700],
    ]);
    const r = readInvoice(d, 'de', false);
    expect(r.ok && r.value.content.lines).toEqual(quote.lines);
  });
});

const arbLine = fc.record({
  group: fc.constantFrom('', 'Material', 'Arbeitslohn'),
  name: fc.string({ minLength: 1, maxLength: 200 }).filter((s) => s.trim() === s && s !== ''),
  description: fc.constantFrom('', 'Zweite Zeile\nund dritte'),
  quantity: fc.integer({ min: -999_999, max: 999_999 }).filter((q) => q !== 0).map(quantity),
  unit: fc.constantFrom(...UNITS),
  unitPrice: fc.integer({ min: 0, max: 99_999_999 }).map(cents),
  vatRate: fc.constantFrom(...VAT_RATES),
  discount: fc.oneof(fc.constant(NO_DISCOUNT), fc.integer({ min: 1, max: 10_000 }).map((r) => ({ kind: 'percent' as const, rate: basisPoints(r) }))),
});

describe('draft ↔ invoice', () => {
  const arbService = fc.oneof(
    fc.constant({ kind: 'date' as const, date: '2026-10-15' }),
    fc.constant({ kind: 'period' as const, start: '2026-10-01', end: '2026-10-31' }),
  );
  const arbEvent = fc.record({
    serviceTime: fc.constantFrom(null, { start: '09:00', end: '' }, { start: '09:00', end: '16:00' }),
    serviceLocation: fc.constantFrom('', 'Wertheim'),
    ticketNumber: fc.constantFrom('', 'T-4711'),
    participant: fc.constantFrom('', 'Max Muster'),
  });

  it('an invoice survives the round trip through the draft, in both languages', () =>
    fc.assert(
      fc.property(
        fc.array(arbLine, { maxLength: 5 }),
        arbService,
        fc.constantFrom(...TAX_TREATMENTS),
        fc.integer({ min: 0, max: 365 }),
        fc.constantFrom('de' as const, 'en' as const),
        arbEvent,
        fc.constantFrom(null, 'o1'),
        (lines, service, taxTreatment, paymentTermDays, locale, event, organiser) => {
          const inv = sampleInvoice({ lines, service, taxTreatment, paymentTermDays, ...event });
          const r = readInvoice(draftFromInvoice({ customerId: 'c1', accountId: 'a1', organiserId: organiser }, inv, locale, key), locale, false);
          if (hasNegativeRate(invoiceTotals(inv, false))) return problems(r).join() === 'lines:negativeTotal';
          return r.ok && r.value.customerId === 'c1' && r.value.accountId === 'a1' && r.value.organiserId === organiser && JSON.stringify(r.value.content) === JSON.stringify(inv);
        },
      ),
      fcParams,
    ));
});

describe('cancellation', () => {
  it('reverses every line and keeps service, tax treatment and references, without the texts and the term', () => {
    const original = sampleInvoice({ introText: 'Hallo', paymentTermDays: 14 });
    const c = cancellationContent(original, '2026-11-05');
    expect(c).toEqual({ ...original, date: '2026-11-05', paymentTermDays: 0, introText: '', closingText: '', lines: original.lines.map((l) => ({ ...l, quantity: -l.quantity })) });
  });

  it('keeps the time and the place of the service, the ticket and the participant (F32)', () => {
    const event = { serviceTime: { start: '09:00', end: '16:00' }, serviceLocation: 'Wertheim', ticketNumber: 'T-4711', participant: 'Max Muster' };
    expect(cancellationContent(sampleInvoice(event), '2026-11-05')).toMatchObject(event);
  });

  it('is never dated before the invoice it cancels', () => {
    expect(cancellationContent(sampleInvoice({ date: '2026-12-01' }), '2026-11-05').date).toBe('2026-12-01');
  });

  it('its totals are those of the invoice with the opposite sign, per rate and with every tax treatment', () =>
    fc.assert(
      fc.property(fc.array(arbLine, { minLength: 1, maxLength: 8 }), fc.constantFrom(...TAX_TREATMENTS), fc.boolean(), (lines, taxTreatment, smallBusiness) => {
        const original = sampleInvoice({ lines, taxTreatment });
        const o = invoiceTotals(original, smallBusiness);
        const c = invoiceTotals(cancellationContent(original, '2026-11-05'), smallBusiness);
        return (
          c.net === -o.net &&
          c.tax === -o.tax &&
          c.gross === -o.gross &&
          c.byRate.length === o.byRate.length &&
          c.byRate.every((r, i) => r.rate === o.byRate[i]?.rate && r.net === -o.byRate[i].net && r.tax === -o.byRate[i].tax)
        );
      }),
      fcParams,
    ));

  it('a copy of an invoice is a new draft of today with its content', () => {
    const original = sampleInvoice();
    const parties = { customerId: 'c1', accountId: 'a1', organiserId: 'o1' };
    const copy = invoiceDraftFromCopy(parties, original, '2026-11-05', 'de', key);
    expect(copy).toEqual({ ...draftFromInvoice(parties, original, 'de', key), date: '2026-11-05', lines: copy.lines });
    expect(readInvoice(copy, 'de', false)).toEqual({ ok: true, value: { ...parties, content: { ...original, date: '2026-11-05' } } });
  });
});

describe('issueProblems', () => {
  const facts = (over: Partial<IssueFacts> = {}): IssueFacts => ({
    lineCount: 2,
    gross: cents(158_538),
    taxTreatment: 'standard',
    customer: sampleContact(),
    ownVatId: 'DE136695976',
    accountActive: true,
    organiserActive: true,
    smallBusinessRefusal: null,
    ...over,
  });
  const noAddress = sampleContact({ address: null });
  const inAustria = (vatId: string) => sampleContact({ address: { street: 'Ring 1', postalCode: '1010', city: 'Wien', country: 'AT' }, vatId });

  it('a complete draft can be issued', () => {
    expect(issueProblems(facts())).toEqual([]);
  });

  it('refuses the small business treatment when the exemption has ended, with the reason', () => {
    expect(issueProblems(facts({ smallBusinessRefusal: { reason: 'currentYear', from: '2026-06-02' } }))).toEqual(['smallBusinessLimit']);
    expect(issueProblems(facts({ smallBusinessRefusal: { reason: 'previousYear', from: '2027-01-01' } }))).toEqual(['smallBusinessPreviousYear']);
  });

  it('needs a customer, a line and an active account', () => {
    expect(issueProblems(facts({ customer: null, lineCount: 0, accountActive: false }))).toEqual(['noCustomer', 'noLines', 'accountRemoved']);
  });

  it('an organiser that was deleted keeps the invoice from being issued; none is fine (F33)', () => {
    expect(issueProblems(facts({ organiserActive: false }))).toEqual(['organiserRemoved']);
    expect(issueProblems(facts({ organiserActive: false, accountActive: false }))).toEqual(['accountRemoved', 'organiserRemoved']);
  });

  it('needs the address of the customer, except for a small amount invoice up to 250 € gross', () => {
    expect(issueProblems(facts({ customer: noAddress, gross: SMALL_AMOUNT_LIMIT }))).toEqual([]);
    expect(issueProblems(facts({ customer: noAddress, gross: cents(SMALL_AMOUNT_LIMIT + 1) }))).toEqual(['customerAddress']);
    // § 33 UStDV does not apply to reverse charge
    expect(issueProblems(facts({ customer: noAddress, gross: cents(10_000), taxTreatment: 'reverseCharge' }))).toEqual(['customerAddress']);
  });

  it('an intra-community supply needs both VAT IDs, the customer’s from another EU state', () => {
    expect(issueProblems(facts({ taxTreatment: 'intraCommunitySupply', customer: inAustria('ATU12345678') }))).toEqual([]);
    expect(issueProblems(facts({ taxTreatment: 'intraCommunitySupply', customer: inAustria('') }))).toEqual(['customerVatId']);
    expect(issueProblems(facts({ taxTreatment: 'intraCommunitySupply', customer: sampleContact() }))).toEqual(['customerVatId']);
    expect(issueProblems(facts({ taxTreatment: 'intraCommunitySupply', customer: inAustria('ATU12345678'), ownVatId: '' }))).toEqual(['ownVatId']);
  });

  it('reverse charge needs both VAT IDs only for a customer in another EU state', () => {
    expect(issueProblems(facts({ taxTreatment: 'reverseCharge', customer: sampleContact({ vatId: '' }), ownVatId: '' }))).toEqual([]);
    expect(issueProblems(facts({ taxTreatment: 'reverseCharge', customer: inAustria(''), ownVatId: '' }))).toEqual(['customerVatId', 'ownVatId']);
    const inSwitzerland = sampleContact({ address: { street: 'Bahnhofstrasse 1', postalCode: '8001', city: 'Zürich', country: 'CH' }, vatId: '' });
    expect(issueProblems(facts({ taxTreatment: 'reverseCharge', customer: inSwitzerland }))).toEqual([]);
  });

  it('a service not taxable in Germany needs the address of the customer, also for a small amount, but no VAT ID', () => {
    const inUsa = sampleContact({ address: { street: '1 Main St', postalCode: '10001', city: 'New York', country: 'US' }, vatId: '' });
    expect(issueProblems(facts({ taxTreatment: 'notTaxable', customer: inUsa, ownVatId: '' }))).toEqual([]);
    expect(issueProblems(facts({ taxTreatment: 'notTaxable', customer: noAddress, gross: cents(10_000) }))).toEqual(['customerAddress']);
  });
});

describe('lists', () => {
  it('searches the customer and the subject', () => {
    expect(invoiceMatches(sampleInvoice(), 'Kunde GmbH', 'kunde')).toBe(true);
    expect(invoiceMatches(sampleInvoice(), 'Kunde GmbH', 'relaunch')).toBe(true);
    expect(invoiceMatches(sampleInvoice(), 'Kunde GmbH', 'Logo')).toBe(false);
  });

  it('searches the participant and the ticket number of an event (F32)', () => {
    const inv = sampleInvoice({ participant: 'Max Muster', ticketNumber: 'T-4711' });
    expect(invoiceMatches(inv, 'Kunde GmbH', 'max')).toBe(true);
    expect(invoiceMatches(inv, 'Kunde GmbH', 't-4711')).toBe(true);
  });

  it('newest first', () => {
    const invoices = [sampleInvoice({ date: '2026-10-01' }), sampleInvoice({ date: '2026-10-31', subject: 'B' }), sampleInvoice({ date: '2026-10-31', subject: 'A' })];
    expect(invoices.sort(byInvoiceDate).map((i) => `${i.date} ${i.subject}`)).toEqual(['2026-10-31 A', '2026-10-31 B', '2026-10-01 Website-Relaunch']);
  });
});

describe('smallBusinessRefusalOf: the small business treatment of an invoice after the limit', () => {
  const crossed = [
    { date: '2026-03-01', amount: cents(6_000_000) },
    { date: '2026-06-02', amount: cents(4_000_001) },
  ];
  const inv = (date: string, taxTreatment: 'standard' | 'notTaxable' = 'standard') => ({ date, taxTreatment });

  it('refuses a small business invoice dated after the crossing day, and only that', () => {
    expect(smallBusinessRefusalOf(inv('2026-06-03'), true, crossed)).toEqual({ reason: 'currentYear', from: '2026-06-02' });
    expect(smallBusinessRefusalOf(inv('2026-06-02'), true, crossed)).toBeNull();
    expect(smallBusinessRefusalOf(inv('2026-05-30'), true, crossed)).toBeNull();
  });

  it('does not touch a regular business, whose invoices charge VAT', () => {
    expect(smallBusinessRefusalOf(inv('2026-06-03'), false, crossed)).toBeNull();
  });

  it('does not touch a service not taxable in Germany: it shows no VAT after the crossing either', () => {
    expect(smallBusinessRefusalOf(inv('2026-06-03', 'notTaxable'), true, crossed)).toBeNull();
  });
});
