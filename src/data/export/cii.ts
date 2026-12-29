// An e-invoice as XRechnung in the CII syntax (UN/CEFACT Cross Industry Invoice, D16B). The XML is written as text, so the
// same invoice always gives the same bytes. The order of the elements is that of the schema; what the XML has to say is
// checked against the official validator of KoSIT (tests/einvoice/kosit.test.ts), not here.
// Source: XRechnung 3.0.2, https://xeinkauf.de/xrechnung/versionen-und-bundles/

import type { AccountDetails } from '../../domain/bankAccount';
import type { Address } from '../../domain/check';
import type { Buyer, EInvoice, EInvoiceLine, ElectronicAddress, Reduction, Seller, VatCategory } from '../../domain/einvoice/model';
import { toDecimalString, toPercentString, toQuantityString, type BasisPoints } from '../../domain/money';
import { escapeXml } from '../import/xml';

/** BT-24: the specification the invoice follows */
const XRECHNUNG = 'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0';
/** BT-23: the business process of an ordinary invoice */
const BILLING_PROCESS = 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0';

/** Codes of the UN/CEFACT and EAS code lists */
const CODE = {
  /** UNTDID 1001: commercial invoice */
  invoice: '380',
  /** UNTDID 1001: corrected invoice, for a cancellation with the opposite amounts */
  correctedInvoice: '384',
  /** UNTDID 1001: invoicing data sheet, which marks the identifier of the invoiced object (BT-18) */
  invoicedObject: '130',
  /** UNTDID 4461: SEPA credit transfer */
  sepaTransfer: '58',
  /** UNTDID 4461: online payment service */
  onlinePayment: '68',
  /** UNTDID 5189: discount */
  discount: '95',
  /** The date format YYYYMMDD */
  date: '102',
} as const;

const NAMESPACES = [
  ['rsm', 'urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100'],
  ['ram', 'urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100'],
  ['qdt', 'urn:un:unece:uncefact:data:standard:QualifiedDataType:100'],
  ['udt', 'urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100'],
] as const;

/** An element with a text; nothing for an empty text, because the rules forbid empty elements (PEPPOL-EN16931-R008) */
const leaf = (name: string, text: string, attribute = ''): string => (text ? `<${name}${attribute}>${escapeXml(text)}</${name}>` : '');
/** An element with children that were written already; nothing when all of them are empty */
const node = (name: string, ...children: string[]): string => {
  const content = children.join('');
  return content ? `<${name}>${content}</${name}>` : '';
};
const all = <T>(items: readonly T[], write: (item: T) => string): string => items.map(write).join('');

const compactDate = (iso: string): string => iso.replaceAll('-', '');
const date = (name: string, iso: string): string => node(name, leaf('udt:DateTimeString', compactDate(iso), ` format="${CODE.date}"`));

/** The XRechnung as an XML document */
export function toCii(e: EInvoice): string {
  const body = [
    node(
      'rsm:ExchangedDocumentContext',
      node('ram:BusinessProcessSpecifiedDocumentContextParameter', leaf('ram:ID', BILLING_PROCESS)),
      node('ram:GuidelineSpecifiedDocumentContextParameter', leaf('ram:ID', XRECHNUNG)),
    ),
    node(
      'rsm:ExchangedDocument',
      leaf('ram:ID', e.number),
      leaf('ram:TypeCode', e.precedingInvoice ? CODE.correctedInvoice : CODE.invoice),
      date('ram:IssueDateTime', e.date),
      all(e.notes, (n) => node('ram:IncludedNote', leaf('ram:Content', n))),
    ),
    node('rsm:SupplyChainTradeTransaction', all(e.lines, (l) => line(l, e)), agreement(e), delivery(e), settlement(e)),
  ].join('');
  const namespaces = NAMESPACES.map(([prefix, uri]) => ` xmlns:${prefix}="${uri}"`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<rsm:CrossIndustryInvoice${namespaces}>${body}</rsm:CrossIndustryInvoice>\n`;
}

/** The rate; a supply outside the scope of VAT has none on its lines and discounts (BR-O-05) */
const rateOf = (category: VatCategory, rate: BasisPoints): string => (category.code === 'O' ? '' : toPercentString(rate));

/** The VAT category of a line, or of a discount of the document */
const lineTax = (name: string, category: VatCategory, rate: BasisPoints): string =>
  node(name, leaf('ram:TypeCode', 'VAT'), leaf('ram:CategoryCode', category.code), leaf('ram:RateApplicablePercent', rateOf(category, rate)));

/** The VAT of one rate in the totals (BG-23), with the reason when none is charged */
const vatBreakdown = (v: EInvoice['vat'][number], category: VatCategory): string =>
  node(
    'ram:ApplicableTradeTax',
    leaf('ram:CalculatedAmount', toDecimalString(v.tax)),
    leaf('ram:TypeCode', 'VAT'),
    leaf('ram:ExemptionReason', category.reason),
    leaf('ram:BasisAmount', toDecimalString(v.taxable)),
    leaf('ram:CategoryCode', category.code),
    leaf('ram:ExemptionReasonCode', category.reasonCode),
    // always there (BR-DE-14), also outside the scope of VAT
    leaf('ram:RateApplicablePercent', toPercentString(v.rate)),
  );

const reduction = (r: Reduction, reason: string, category = ''): string =>
  node(
    'ram:SpecifiedTradeAllowanceCharge',
    node('ram:ChargeIndicator', leaf('udt:Indicator', String(r.charge))),
    r.percent ? leaf('ram:CalculationPercent', toPercentString(r.percent.rate)) + leaf('ram:BasisAmount', toDecimalString(r.percent.base)) : '',
    leaf('ram:ActualAmount', toDecimalString(r.amount)),
    // the code list of charges has no code for a discount, so a charge gives only the text
    r.charge ? '' : leaf('ram:ReasonCode', CODE.discount),
    leaf('ram:Reason', reason),
    category,
  );

const line = (l: EInvoiceLine, e: EInvoice): string =>
  node(
    'ram:IncludedSupplyChainTradeLineItem',
    node('ram:AssociatedDocumentLineDocument', leaf('ram:LineID', l.id), node('ram:IncludedNote', leaf('ram:Content', l.note))),
    node('ram:SpecifiedTradeProduct', leaf('ram:Name', l.name), leaf('ram:Description', l.description)),
    node('ram:SpecifiedLineTradeAgreement', node('ram:NetPriceProductTradePrice', leaf('ram:ChargeAmount', toDecimalString(l.unitPrice)))),
    node('ram:SpecifiedLineTradeDelivery', leaf('ram:BilledQuantity', toQuantityString(l.quantity), ` unitCode="${l.unit}"`)),
    node(
      'ram:SpecifiedLineTradeSettlement',
      lineTax('ram:ApplicableTradeTax', e.vatCategory, l.rate),
      l.discount ? reduction(l.discount, e.discountReason) : '',
      node('ram:SpecifiedTradeSettlementLineMonetarySummation', leaf('ram:LineTotalAmount', toDecimalString(l.net))),
    ),
  );

const address = (a: Address, line2 = ''): string =>
  node('ram:PostalTradeAddress', leaf('ram:PostcodeCode', a.postalCode), leaf('ram:LineOne', a.street), leaf('ram:LineTwo', line2), leaf('ram:CityName', a.city), leaf('ram:CountryID', a.country));

const electronicAddress = (a: ElectronicAddress): string => node('ram:URIUniversalCommunication', leaf('ram:URIID', a.id, ` schemeID="${a.scheme}"`));

/** "VA" is the VAT ID, "FC" the tax number */
const taxRegistration = (scheme: 'VA' | 'FC', id: string): string => node('ram:SpecifiedTaxRegistration', leaf('ram:ID', id, ` schemeID="${scheme}"`));

const seller = (s: Seller): string =>
  node(
    'ram:SellerTradeParty',
    leaf('ram:ID', s.id),
    leaf('ram:Name', s.name),
    node('ram:SpecifiedLegalOrganization', leaf('ram:TradingBusinessName', s.tradingName)),
    node(
      'ram:DefinedTradeContact',
      leaf('ram:PersonName', s.name),
      node('ram:TelephoneUniversalCommunication', leaf('ram:CompleteNumber', s.phone)),
      node('ram:EmailURIUniversalCommunication', leaf('ram:URIID', s.email)),
    ),
    address(s.address),
    electronicAddress(s.electronicAddress),
    taxRegistration('VA', s.vatId),
    taxRegistration('FC', s.taxNumber),
  );

const buyer = (b: Buyer): string =>
  node(
    'ram:BuyerTradeParty',
    leaf('ram:ID', b.id),
    leaf('ram:Name', b.name),
    node('ram:DefinedTradeContact', leaf('ram:PersonName', b.contactPerson)),
    address(b.address, b.addressLine2),
    electronicAddress(b.electronicAddress),
    taxRegistration('VA', b.vatId),
  );

const agreement = (e: EInvoice): string =>
  node(
    'ram:ApplicableHeaderTradeAgreement',
    leaf('ram:BuyerReference', e.buyerReference),
    seller(e.seller),
    buyer(e.buyer),
    node('ram:BuyerOrderReferencedDocument', leaf('ram:IssuerAssignedID', e.orderReference)),
    e.invoicedObject ? node('ram:AdditionalReferencedDocument', leaf('ram:IssuerAssignedID', e.invoicedObject), leaf('ram:TypeCode', CODE.invoicedObject)) : '',
  );

/** The group is required by the schema, also when there is nothing to say in it (a period of service is in the settlement) */
function delivery(e: EInvoice): string {
  const { name, address: place } = e.deliverTo;
  const content =
    node('ram:ShipToTradeParty', leaf('ram:Name', name), place ? address(place) : '') +
    (e.service.kind === 'date' ? node('ram:ActualDeliverySupplyChainEvent', date('ram:OccurrenceDateTime', e.service.date)) : '');
  return `<ram:ApplicableHeaderTradeDelivery>${content}</ram:ApplicableHeaderTradeDelivery>`;
}

function paymentMeans(a: AccountDetails): string {
  switch (a.kind) {
    case 'bank':
      return node(
        'ram:SpecifiedTradeSettlementPaymentMeans',
        leaf('ram:TypeCode', CODE.sepaTransfer),
        node('ram:PayeePartyCreditorFinancialAccount', leaf('ram:IBANID', a.iban), leaf('ram:AccountName', a.holder)),
        node('ram:PayeeSpecifiedCreditorFinancialInstitution', leaf('ram:BICID', a.bic)),
      );
    case 'paypal':
      return node('ram:SpecifiedTradeSettlementPaymentMeans', leaf('ram:TypeCode', CODE.onlinePayment), leaf('ram:Information', `PayPal: ${a.email}`));
  }
}

const settlement = (e: EInvoice): string =>
  node(
    'ram:ApplicableHeaderTradeSettlement',
    // BT-83: what the customer writes on the transfer
    leaf('ram:PaymentReference', e.number),
    leaf('ram:InvoiceCurrencyCode', 'EUR'),
    paymentMeans(e.account),
    all(e.vat, (v) => vatBreakdown(v, e.vatCategory)),
    e.service.kind === 'period' ? node('ram:BillingSpecifiedPeriod', date('ram:StartDateTime', e.service.start), date('ram:EndDateTime', e.service.end)) : '',
    all(e.allowances, (a) => reduction(a, e.discountReason, lineTax('ram:CategoryTradeTax', e.vatCategory, a.rate))),
    e.dueDate ? node('ram:SpecifiedTradePaymentTerms', date('ram:DueDateDateTime', e.dueDate)) : '',
    node(
      'ram:SpecifiedTradeSettlementHeaderMonetarySummation',
      leaf('ram:LineTotalAmount', toDecimalString(e.totals.lines)),
      e.totals.charges > 0 ? leaf('ram:ChargeTotalAmount', toDecimalString(e.totals.charges)) : '',
      e.totals.allowances > 0 ? leaf('ram:AllowanceTotalAmount', toDecimalString(e.totals.allowances)) : '',
      leaf('ram:TaxBasisTotalAmount', toDecimalString(e.totals.net)),
      leaf('ram:TaxTotalAmount', toDecimalString(e.totals.tax), ' currencyID="EUR"'),
      leaf('ram:GrandTotalAmount', toDecimalString(e.totals.gross)),
      leaf('ram:DuePayableAmount', toDecimalString(e.totals.gross)),
    ),
    e.precedingInvoice
      ? node(
          'ram:InvoiceReferencedDocument',
          leaf('ram:IssuerAssignedID', e.precedingInvoice.number),
          node('ram:FormattedIssueDateTime', leaf('qdt:DateTimeString', compactDate(e.precedingInvoice.date), ` format="${CODE.date}"`)),
        )
      : '',
  );
