/** The values of one tax year that kontor needs. Each value names its source in the file of its year. */
import type { Cents } from '../../money';

/** The Kennzahlen of the advance return that kontor fills, as the text printed on the form */
export interface VatReturnFields {
  /** Supplies and other services taxed at 19 %: net base (Bemessungsgrundlage) in whole euros, and the tax beside it */
  taxable19: string;
  /** The same at 7 % */
  taxable7: string;
  /** Intra-community supplies to a buyer with a VAT ID (§ 4 Nr. 1 Buchst. b UStG): base */
  intraCommunitySupply: string;
  /** Other services to a business in another EU member state, not taxable in Germany (§ 18b Satz 1 Nr. 2 UStG): base */
  euServices: string;
  /** Domestic supplies where the customer owes the tax (§ 13b Abs. 5 UStG): base */
  reverseChargeSupplied: string;
  /** Other supplies not taxable in Germany (place of supply abroad): base */
  otherNotTaxable: string;
  /** Input tax from invoices of other businesses (§ 15 Abs. 1 Satz 1 Nr. 1 UStG) */
  inputTax: string;
  /** Remaining prepayment (positive) or surplus (negative) */
  remainingPrepayment: string;
  /** Services of a supplier in another EU state for which the recipient owes the tax (§ 13b Abs. 1 UStG): base */
  euReverseCharge: string;
  /** The tax beside it */
  euReverseChargeTax: string;
  /** Other services for which the recipient owes the tax, among them those of a supplier established abroad (§ 13b Abs. 2 Nr. 1 UStG): base */
  otherReverseCharge: string;
  /** The tax beside it */
  otherReverseChargeTax: string;
  /** Input tax from services under § 13b UStG (§ 15 Abs. 1 Satz 1 Nr. 4 UStG) */
  inputTaxReverseCharge: string;
}

/** A line of the Anlage EÜR: its row and its Kennzahl, as printed on the form */
export interface EurFormLine {
  zeile: number;
  kz: string;
}

/** The lines of the Anlage EÜR that kontor fills (#34) */
export interface EurLines {
  /** Income of a small business (§ 19 Abs. 1 UStG), the whole amount received */
  smallBusinessIncome: EurFormLine;
  /** Of it: turnover not taxable in Germany */
  smallBusinessNotTaxable: EurFormLine;
  /** Income with German VAT, net */
  taxableIncome: EurFormLine;
  /** Income that is tax-free, not taxable in Germany, at 0 % or for which the recipient owes the tax (§ 13b UStG) */
  taxFreeIncome: EurFormLine;
  /** The VAT received with the income */
  vatReceived: EurFormLine;
  /** VAT refunded by the tax office */
  vatRefunded: EurFormLine;
  /** Input tax paid that is deductible under § 15 UStG */
  inputTaxPaid: EurFormLine;
  /** VAT paid to the tax office */
  vatPaid: EurFormLine;
}

export interface TaxYearParams {
  year: number;
  /** The turnover limits of the small business scheme (§ 19 Abs. 1 UStG), net turnover in cents */
  smallBusiness: {
    /** The turnover of the previous calendar year may not exceed this */
    previousYearLimit: Cents;
    /** The turnover of the current calendar year is expected not to exceed this */
    currentYearLimit: Cents;
    /** Calendar years the waiver of the scheme binds (§ 19 Abs. 3 Satz 3 UStG) */
    waiverBindingYears: number;
  };
  /** The advance VAT return (Umsatzsteuer-Voranmeldung, UStVA): when it is due and the form fields kontor fills */
  vatReturn: {
    /** The day of the month after the period on which the return is due */
    dueDay: number;
    /** The months the due date moves with permanent extension (Dauerfristverlängerung) */
    extensionMonths: number;
    /** The field numbers (Kennzahlen) of the form. The tax of the fields 81 and 86 has no number of its own: it sits beside the base. */
    kz: VatReturnFields;
  };
  /** The summary report of intra-community supplies and services (Zusammenfassende Meldung, ZM) to the Federal Central Tax Office */
  summaryReport: {
    /** The day of the month after the reporting period by which the report is due (§ 18a Abs. 1 Satz 1 UStG). The permanent extension of the advance returns does not apply to it. */
    dueDay: number;
    /** Supplies of goods above this sum of bases in a quarter, or in one of the four before, have to be reported monthly (§ 18a Abs. 1 Satz 2 UStG) */
    monthlySupplyLimit: Cents;
  };
  /** The Anlage EÜR (cash-basis accounting, § 4 Abs. 3 EStG) */
  eur: {
    /** The year of the official form the lines were checked against */
    formYear: number;
    lines: EurLines;
    /**
     * The days after the turn of the year in which a payment to or from the tax office that falls due then still counts in
     * the year it belongs to (§ 11 Abs. 1 Satz 2 and Abs. 2 Satz 2 EStG, "kurze Zeit")
     */
    shortPeriodDays: number;
  };
  tradeTax: {
    /** Lowest multiplier (Hebesatz) of the trade tax, in percent; a municipality may not set less (§ 16 Abs. 4 Satz 2 GewStG) */
    minMultiplierPercent: number;
  };
}
