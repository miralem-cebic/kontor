import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { eInvoiceOf, eInvoiceXml } from '../../src/app/eInvoice';
import { parseXml, type XmlElement } from '../../src/data/import/xml';
import type { EInvoice } from '../../src/domain/einvoice/model';
import { invoiceTotals } from '../../src/domain/invoice';
import { basisPoints, cents, quantity, sum } from '../../src/domain/money';
import { E_INVOICE_CASES, issuedInvoice, type IssuedInvoice } from '../fixtures/einvoice/cases';
import { fcParams, sampleContact, sampleLine, sampleProfile } from './fixtures';

const made = (inv: IssuedInvoice): EInvoice => {
  const r = eInvoiceOf(inv);
  if (!r.ok) throw new Error(r.error.join(', '));
  return r.value;
};
const problems = (inv: Parameters<typeof eInvoiceOf>[0]) => {
  const r = eInvoiceOf(inv);
  return r.ok ? [] : r.error;
};
const xmlOf = (inv: IssuedInvoice): string => {
  const r = eInvoiceXml(inv);
  if (!r.ok) throw new Error(r.error.join(', '));
  return r.value;
};

/** Every element at the path of names, without prefixes */
function find(xml: string, ...path: string[]): XmlElement[] {
  const doc = parseXml(xml);
  if (!doc.ok) throw new Error(doc.error.kind);
  let at: XmlElement[] = [doc.value];
  for (const name of path) at = at.flatMap((e) => e.children.filter((c): c is XmlElement => typeof c !== 'string' && c.name.split(':')[1] === name));
  return at;
}
const texts = (xml: string, ...path: string[]): string[] => find(xml, ...path).map((e) => e.children.filter((c) => typeof c === 'string').join(''));
const SETTLEMENT = ['SupplyChainTradeTransaction', 'ApplicableHeaderTradeSettlement'];
const AGREEMENT = ['SupplyChainTradeTransaction', 'ApplicableHeaderTradeAgreement'];

describe('e-invoice of an issued invoice', () => {
  it('has the totals and the VAT per rate of the invoice', () => {
    // 12.5 h × 85.00 € = 1,062.50 € at 19 % (201.875 → 201.88 €), 300.00 € at 7 % (21.00 €)
    const e = made(issuedInvoice());
    expect(e.vat).toEqual([
      { rate: 700, taxable: 30_000, tax: 2_100 },
      { rate: 1900, taxable: 106_250, tax: 20_188 },
    ]);
    expect(e.totals).toEqual({ lines: 136_250, allowances: 0, net: 136_250, tax: 22_288, gross: 158_538 });
  });

  it('names the owner as the seller and the business as its trading name', () => {
    const { seller } = made(issuedInvoice());
    expect(seller).toMatchObject({ name: 'Erika Mustermann', tradingName: 'Muster Design', vatId: 'DE136695976', taxNumber: '12/345/67890' });
  });

  it('leaves out a trading name that is the name of the owner', () => {
    expect(made(issuedInvoice({}, { company: sampleProfile({ name: 'Erika Mustermann' }) })).seller.tradingName).toBe('');
  });

  it('identifies a seller without a VAT ID by the tax number (BR-CO-26)', () => {
    expect(made(issuedInvoice()).seller.id).toBe('');
    expect(made(issuedInvoice({}, { company: sampleProfile({ tax: { ...sampleProfile().tax, vatId: '' } }) })).seller.id).toBe('12/345/67890');
  });

  it('takes the buyer reference from the Leitweg-ID, the order number or the customer number, in this order', () => {
    expect(made(issuedInvoice({ leitwegId: '04011000-12345-03' })).buyerReference).toBe('04011000-12345-03');
    expect(made(issuedInvoice()).buyerReference).toBe('PO-4711');
    expect(made(issuedInvoice({ orderReference: '' })).buyerReference).toBe('K-1001');
  });

  it('sends to the Leitweg-ID of a public buyer, otherwise to the email address', () => {
    expect(made(issuedInvoice({ leitwegId: '04011000-12345-03' })).buyer.electronicAddress).toEqual({ scheme: '0204', id: '04011000-12345-03' });
    expect(made(issuedInvoice()).buyer.electronicAddress).toEqual({ scheme: 'EM', id: 'einkauf@kunde.example' });
  });

  it('writes the discount of a line as an allowance, and of a deduction as a charge', () => {
    const discount = { kind: 'percent', rate: basisPoints(1000) } as const;
    const [normal, deduction] = made(issuedInvoice({ lines: [sampleLine({ discount }), sampleLine({ quantity: quantity(-1000), discount })] })).lines;
    expect(normal).toMatchObject({ net: 95_625, discount: { charge: false, amount: 10_625, percent: { rate: 1000, base: 106_250 } } });
    expect(deduction).toMatchObject({ net: -7_650, discount: { charge: true, amount: 850, percent: { rate: 1000, base: 8_500 } } });
  });

  it('shares the discount of the document between the rates', () => {
    const e = made(issuedInvoice({ discount: { kind: 'amount', amount: cents(10_001) } }));
    expect(e.allowances.map((a) => a.rate)).toEqual([700, 1900]);
    expect(sum(e.allowances.map((a) => a.amount))).toBe(10_001);
    expect(e.totals).toMatchObject({ lines: 136_250, allowances: 10_001, net: 126_249 });
  });

  it('puts the texts, the time and the place of an event into notes, in the language of the customer', () => {
    const event = { service: { kind: 'date', date: '2026-10-30' }, serviceTime: { start: '09:00', end: '16:00' }, serviceLocation: 'Köln' } as const;
    expect(made(issuedInvoice(event)).notes).toEqual(['Website-Relaunch', 'Vielen Dank für Ihren Auftrag.', 'Leistungsdatum: 30.10.2026, 09:00–16:00 Uhr', 'Ort: Köln']);
    expect(made(issuedInvoice(event, { customer: sampleContact({ language: 'en' }) })).notes).toContain('Place: Köln');
  });

  it('adds up for any lines and discounts (BR-CO-10, BR-CO-13, BR-CO-14, BR-S-08)', () => {
    const discount = fc.oneof(
      fc.constant({ kind: 'none' } as const),
      fc.integer({ min: 1, max: 10_000 }).map((rate) => ({ kind: 'percent', rate: basisPoints(rate) }) as const),
      fc.integer({ min: 1, max: 100 }).map((amount) => ({ kind: 'amount', amount: cents(amount) }) as const),
    );
    const line = fc
      .record({ q: fc.integer({ min: 1, max: 100_000 }), p: fc.integer({ min: 100_000, max: 1_000_000 }), rate: fc.constantFrom(700, 1900), discount })
      .map(({ q, p, rate, discount: d }) => sampleLine({ quantity: quantity(q), unitPrice: cents(p), vatRate: basisPoints(rate), discount: d }));
    fc.assert(
      fc.property(fc.array(line, { minLength: 1, maxLength: 8 }), discount, (lines, d) => {
        const inv = issuedInvoice({ lines, discount: d });
        const e = made(inv);
        const expected = invoiceTotals(inv, false);
        expect(sum(e.lines.map((l) => l.net))).toBe(e.totals.lines);
        expect(sum(e.allowances.map((a) => a.amount))).toBe(e.totals.allowances);
        expect(e.totals.lines - e.totals.allowances).toBe(e.totals.net);
        for (const v of e.vat) {
          const net = sum(e.lines.filter((l) => l.rate === v.rate).map((l) => l.net)) - sum(e.allowances.filter((a) => a.rate === v.rate).map((a) => a.amount));
          expect(v.taxable).toBe(net);
        }
        expect(e.totals).toMatchObject({ net: expected.net, tax: expected.tax, gross: expected.gross });
      }),
      fcParams,
    );
  });
});

describe('what keeps an invoice from becoming an e-invoice', () => {
  const customer = (over: Parameters<typeof sampleContact>[0]) => ({ customer: sampleContact(over) });
  const contact = (email: string, phone: string) => ({ company: sampleProfile({ contact: { email, phone } }) });

  it('is nothing for the cases that are validated', () => {
    for (const c of E_INVOICE_CASES) expect(problems(c.invoice()), c.name).toEqual([]);
  });

  it('is a draft', () => expect(problems({ ...issuedInvoice(), issued: null })).toEqual(['notIssued']));
  it('is a cancellation', () => {
    const inv = issuedInvoice();
    expect(problems({ ...inv, cancels: { id: inv.id, number: 'RE-2026-0001', date: '2026-10-31' } })).toEqual(['cancellation']);
  });
  it.each(['reverseCharge', 'intraCommunitySupply', 'notTaxable'] as const)('is the tax treatment %s', (taxTreatment) => expect(problems(issuedInvoice({ taxTreatment }))).toEqual(['vatCase']));
  it('is a small business', () => {
    const company = sampleProfile({ tax: { ...sampleProfile().tax, vat: { kind: 'smallBusiness' } } });
    expect(problems(issuedInvoice({}, { company }))).toEqual(['vatCase']);
  });
  it('is a line at 0 %, which gives no reason', () => expect(problems(issuedInvoice({ lines: [sampleLine({ vatRate: basisPoints(0) })] }))).toEqual(['vatCase']));
  it.each([
    ['customerAddress', issuedInvoice({}, customer({ address: null }))],
    ['customerAddress', issuedInvoice({}, customer({ address: { street: 'Main St 1', postalCode: '', city: 'Dublin', country: 'IE' } }))],
    ['customerEmail', issuedInvoice({}, customer({ contact: { email: '', phone: '' } }))],
    ['buyerReference', issuedInvoice({ orderReference: '' }, customer({ customerNumber: '' }))],
    ['leitwegId', issuedInvoice({ leitwegId: '04011000-12345-04' })],
    ['ownEmail', issuedInvoice({}, contact('', '+49 221 123456'))],
    ['ownPhone', issuedInvoice({}, contact('erika@example.com', ''))],
  ])('is %s', (problem, inv) => expect(problems(inv)).toEqual([problem]));
  it('names every problem at once', () => expect(problems(issuedInvoice({}, { ...contact('', ''), ...customer({ address: null }) }))).toEqual(['customerAddress', 'ownEmail', 'ownPhone']));
});

describe('XRechnung as CII XML', () => {
  it('writes amounts, rates, quantities and dates exactly', () => {
    const xml = xmlOf(issuedInvoice());
    expect(texts(xml, 'ExchangedDocument', 'ID')).toEqual(['RE-2026-0001']);
    expect(texts(xml, 'ExchangedDocument', 'IssueDateTime', 'DateTimeString')).toEqual(['20261031']);
    expect(texts(xml, 'SupplyChainTradeTransaction', 'IncludedSupplyChainTradeLineItem', 'SpecifiedLineTradeDelivery', 'BilledQuantity')).toEqual(['12.500', '1.000']);
    expect(texts(xml, ...SETTLEMENT, 'ApplicableTradeTax', 'RateApplicablePercent')).toEqual(['7.00', '19.00']);
    expect(texts(xml, ...SETTLEMENT, 'SpecifiedTradeSettlementHeaderMonetarySummation', 'GrandTotalAmount')).toEqual(['1585.38']);
    expect(texts(xml, ...SETTLEMENT, 'SpecifiedTradePaymentTerms', 'DueDateDateTime', 'DateTimeString')).toEqual(['20261114']);
  });

  it('writes large quantities without group separators', () => {
    const xml = xmlOf(issuedInvoice({ lines: [sampleLine({ quantity: quantity(1_234_567) })] }));
    expect(texts(xml, 'SupplyChainTradeTransaction', 'IncludedSupplyChainTradeLineItem', 'SpecifiedLineTradeDelivery', 'BilledQuantity')).toEqual(['1234.567']);
  });

  it('keeps markup in texts as text', () => {
    const xml = xmlOf(issuedInvoice({}, { customer: sampleContact({ name: '<Name>A & B</Name>' }) }));
    expect(texts(xml, ...AGREEMENT, 'BuyerTradeParty', 'Name')).toEqual(['<Name>A & B</Name>']);
  });

  it('has no empty elements (PEPPOL-EN16931-R008), except the delivery, which the schema requires', () => {
    const required = '<ram:ApplicableHeaderTradeDelivery></ram:ApplicableHeaderTradeDelivery>';
    for (const c of E_INVOICE_CASES) expect(xmlOf(c.invoice()).replace(required, ''), c.name).not.toMatch(/<([a-z]+:\w+)[^>]*>\s*<\/\1>|\/>/);
  });

  it('gives the same bytes for the same invoice', () => {
    const inv = issuedInvoice();
    expect(xmlOf(inv)).toBe(xmlOf(structuredClone(inv)));
  });
});
