// Tax parameters for 2027.

import { cents } from '../../money';
import type { TaxYearParams } from './types';

export const PARAMS_2027: TaxYearParams = {
  year: 2027,
  // § 19 Abs. 1 Satz 1 UStG, unchanged from 2026 (the limits of 2025 onward). https://www.gesetze-im-internet.de/ustg_1980/__19.html
  smallBusiness: {
    previousYearLimit: cents(2_500_000),
    currentYearLimit: cents(10_000_000),
    // § 19 Abs. 3 Satz 3 UStG: the waiver binds the entrepreneur for at least five calendar years (checked against the law
    // text of gesetze-im-internet.de on 7 November 2026). The Gesamtumsatz is defined in Abs. 2, the waiver is Abs. 3.
    waiverBindingYears: 5,
  },
  vatReturn: {
    // § 18 Abs. 1 Satz 1 UStG: the return is due on the 10th day after the end of the period.
    // https://www.gesetze-im-internet.de/ustg_1980/__18.html
    dueDay: 10,
    // § 46 UStDV: the permanent extension (Dauerfristverlängerung) moves the date by one month; § 47 UStDV: for monthly
    // returns it comes with a special prepayment of 1/11 (Kz 39, not covered). https://www.gesetze-im-internet.de/ustdv_1980/__46.html
    extensionMonths: 1,
    // The form "USt 1 A" (Umsatzsteuer-Voranmeldung, the form of 2026 until the BMF publishes the one for 2027) and its instructions "USt 1 E":
    // https://www.bundesfinanzministerium.de/Content/DE/Standardartikel/Themen/Steuern/Steuerarten/Umsatzsteuer/umsatzsteuer.html
    // Bases (Bemessungsgrundlagen) are entered in whole euros, taxes in euros and cents.
    kz: {
      taxable19: '81', // supplies and other services at 19 % (§ 12 Abs. 1 UStG)
      taxable7: '86', // the same at 7 % (§ 12 Abs. 2 UStG)
      intraCommunitySupply: '41', // § 4 Nr. 1 Buchst. b, § 6a UStG
      euServices: '21', // § 18b Satz 1 Nr. 2 UStG
      reverseChargeSupplied: '60', // § 13b Abs. 5 UStG
      otherNotTaxable: '45', // place of supply abroad (§§ 3a ff. UStG)
      inputTax: '66', // § 15 Abs. 1 Satz 1 Nr. 1 UStG
      remainingPrepayment: '83', // advance payment, calculated from the lines above
      // § 13b UStG, the recipient owes the tax (#34). Checked against the lines of the official form (tests/fixtures/vat/form-2026.ts)
      euReverseCharge: '46', // line 30: services under § 3a Abs. 2 UStG of a supplier in another EU state (§ 13b Abs. 1 UStG): base
      euReverseChargeTax: '47', // the tax beside it
      otherReverseCharge: '84', // line 32: other services, among them those of a supplier established abroad (§ 13b Abs. 2 Nr. 1 UStG): base
      otherReverseChargeTax: '85', // the tax beside it
      inputTaxReverseCharge: '67', // line 41: input tax from services under § 13b UStG (§ 15 Abs. 1 Satz 1 Nr. 4 UStG)
    },
  },
  summaryReport: {
    // § 18a Abs. 1 Satz 1 UStG: the report is due by the 25th day after the end of the reporting period (month or quarter).
    // https://www.gesetze-im-internet.de/ustg_1980/__18a.html. The BZSt states that the permanent extension of the advance
    // returns does not apply to the ZM: https://www.bzst.de/EN/Businesses/VAT/Recapitulative_statement/Deadlines/deadlines_node.html
    dueDay: 25,
    // § 18a Abs. 1 Satz 2 UStG: the quarter is allowed while the sum of the bases of the intra-community supplies of goods (and
    // of the supplies under § 25b Abs. 2) is not more than 50,000 € in the current quarter or in any of the four before.
    // The services under § 3a Abs. 2 are always reported by quarter (Abs. 2) and do not count towards the sum.
    monthlySupplyLimit: cents(5_000_000),
  },
  eur: {
    // The form of 2026 until the BMF publishes the one for 2027 (`formYear` says so in the view). The official form "Anlage EÜR" 2026 and its instructions: BMF letter of 1 September 2026 (GZ IV C 6 - S 2142/00024/010/001),
    // https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Einkommensteuer/2026-09-01-anlage-EUER-2026.pdf
    // read on 3 December 2026. tests/unit/eur.test.ts compares the lines with tests/fixtures/vat/eur-form-2026.ts.
    formYear: 2026,
    lines: {
      smallBusinessIncome: { zeile: 12, kz: '111' }, // "Betriebseinnahmen als umsatzsteuerlicher Kleinunternehmer", the whole amount received
      smallBusinessNotTaxable: { zeile: 13, kz: '119' }, // "davon nicht steuerbare Umsätze", for information
      taxableIncome: { zeile: 15, kz: '112' }, // "Umsatzsteuerpflichtige Betriebseinnahmen", net
      taxFreeIncome: { zeile: 16, kz: '103' }, // tax-free, not taxable, 0 %, or the recipient owes the tax under § 13b UStG
      vatReceived: { zeile: 17, kz: '140' }, // "Vereinnahmte Umsatzsteuer", when received
      vatRefunded: { zeile: 18, kz: '141' }, // "Vom Finanzamt erstattete ... Umsatzsteuer"
      inputTaxPaid: { zeile: 58, kz: '185' }, // "Gezahlte und nach § 15 UStG abziehbare Vorsteuerbeträge", when paid; § 13b has none
      vatPaid: { zeile: 59, kz: '186' }, // "An das Finanzamt gezahlte ... Umsatzsteuer", from the advance returns
    },
    // The instructions of lines 18 and 59: a refund or prepayment for the previous year that falls due and is paid "innerhalb von
    // 10 Tagen nach Beginn des Kj." belongs to the previous year (§ 11 Abs. 1 Satz 2, Abs. 2 Satz 2 EStG).
    shortPeriodDays: 10,
  },
  tradeTax: {
    // § 16 Abs. 4 Satz 2 GewStG as amended by Article 7 of the law of 29 June 2026 (BGBl. 2026 I Nr. 197): 280 %, for
    // the first time for the Erhebungszeitraum 2027 (§ 36 Abs. 5b GewStG). A municipality with a lower multiplier
    // levies 280 % without a decision of its own. https://www.gesetze-im-internet.de/gewstg/__16.html
    minMultiplierPercent: 280,
  },
};
