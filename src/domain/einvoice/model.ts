// The e-invoice as the semantic model of EN 16931 sees it: the business terms (BT) and groups (BG) kontor fills, before
// any syntax. `fromInvoice.ts` makes it from an issued invoice; `data/export/cii.ts` writes it as XML (ADR 0005).
// Source of the terms and of the German rules (BR-DE-*): XRechnung 3.0.2, https://xeinkauf.de/xrechnung/versionen-und-bundles/
// An empty text means that the term is not given; it is left out of the XML.

import type { AccountDetails } from '../bankAccount';
import type { Address } from '../check';
import type { ServicePeriod } from '../invoice';
import type { BasisPoints, Cents, Quantity } from '../money';
import type { UnitCode } from '../units';

/** Where a party receives e-invoices (BT-34, BT-49): "EM" is an email address, "0204" a Leitweg-ID (code list EAS) */
export interface ElectronicAddress {
  scheme: 'EM' | '0204';
  id: string;
}

/** The seller (BG-4) */
export interface Seller {
  /** BT-29: the tax number of a seller without a VAT ID, because one of BT-29, BT-30 and BT-31 is required (BR-CO-26) */
  id: string;
  /** BT-27: the person who runs the business; kontor is for sole proprietors only */
  name: string;
  /** BT-28: the name of the business; empty when it is the name of the person */
  tradingName: string;
  /** BG-5 */
  address: Address;
  /** BT-42 and BT-43, required by BR-DE-6 and BR-DE-7; the contact (BT-41) is the person above */
  phone: string;
  email: string;
  electronicAddress: ElectronicAddress;
  /** BT-31 */
  vatId: string;
  /** BT-32 */
  taxNumber: string;
}

/** The buyer (BG-7) */
export interface Buyer {
  /** BT-46: the customer number */
  id: string;
  /** BT-44 */
  name: string;
  /** BT-51: the second name line, for example a department */
  addressLine2: string;
  /** BG-8 */
  address: Address;
  /** BT-56 */
  contactPerson: string;
  electronicAddress: ElectronicAddress;
  /** BT-48 */
  vatId: string;
}

/** A discount given as a percentage, with the amount it is taken of (BT-137 and BT-138, BT-93 and BT-94) */
export interface PercentOfBase {
  rate: BasisPoints;
  base: Cents;
}

/** The discount of a line (BG-27). On a deduction it raises the (negative) amount of the line, so it is a charge (BG-28). */
export interface LineDiscount {
  charge: boolean;
  /** BT-136 or BT-141, never negative */
  amount: Cents;
  percent: PercentOfBase | null;
}

/** An invoice line (BG-25); its VAT category (BT-151) is "S", the standard rate category, also for 7 % */
export interface EInvoiceLine {
  /** BT-126 */
  id: string;
  /** BT-153 */
  name: string;
  /** BT-154 */
  description: string;
  /** BT-129 and BT-130 */
  quantity: Quantity;
  unit: UnitCode;
  /** BT-146 */
  unitPrice: Cents;
  discount: LineDiscount | null;
  /** BT-131: after the discount */
  net: Cents;
  /** BT-152 */
  rate: BasisPoints;
}

/** The part of the discount of the whole document that falls on one VAT rate (BG-20) */
export interface DocumentAllowance {
  /** BT-92 */
  amount: Cents;
  percent: PercentOfBase | null;
  /** BT-96 */
  rate: BasisPoints;
}

export interface EInvoice {
  /** BT-1 */
  number: string;
  /** BT-2, YYYY-MM-DD */
  date: string;
  /** BT-9 */
  dueDate: string;
  /** BT-10: required by BR-DE-15 */
  buyerReference: string;
  /** BT-13 */
  orderReference: string;
  /** BT-18: the ticket number of an event (ADR 0008) */
  invoicedObject: string;
  /** BT-22 */
  notes: readonly string[];
  seller: Seller;
  buyer: Buyer;
  /** BT-70: the participant of an event (ADR 0008) */
  deliverTo: string;
  /** BT-72, or BT-73 and BT-74 */
  service: ServicePeriod;
  /** BG-16 */
  account: AccountDetails;
  /** The reason of every discount (BT-139, BT-97), in the language of the invoice */
  discountReason: string;
  lines: readonly EInvoiceLine[];
  allowances: readonly DocumentAllowance[];
  /** The VAT per rate (BG-23), ascending by rate */
  vat: readonly { rate: BasisPoints; taxable: Cents; tax: Cents }[];
  /** BT-106, BT-107, BT-109, BT-110 and BT-112. Nothing is paid when an invoice is issued, so BT-115 is the gross amount. */
  totals: { lines: Cents; allowances: Cents; net: Cents; tax: Cents; gross: Cents };
}
