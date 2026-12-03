// Scenarios 11, 12, 14, 14b, 15 and 16 of #37, built with #34 and #32: expenses for which the recipient owes the tax (§ 13b UStG) and
// payouts without an own invoice. The field numbers and the rules on when the tax arises are from the official form
// "USt 1 A" 2026 and its instructions (tests/fixtures/vat/form-2026.ts); the law text was read at gesetze-im-internet.de
// and dejure.org on 15 November 2026. kontor gives no tax advice; what could not be verified is marked UNVERIFIED.

import type { VatScenario } from './helpers';
import { foreignExpense, invoiceOf, payoutRows, R7 } from './helpers';
import { expenseTaxDate } from '../../../src/domain/expense';

const OCT = { year: 2026, kind: 'month', index: 10 } as const;
const SEP = { year: 2026, kind: 'month', index: 9 } as const;
const NOV = { year: 2026, kind: 'month', index: 11 } as const;
const Q3 = { year: 2026, kind: 'quarter', index: 3 } as const;
const Q4 = { year: 2026, kind: 'quarter', index: 4 } as const;

/**
 * Scenario 16: a service performed on 20 September and paid on 20 November, from a supplier in another EU state or abroad,
 * with the invoice of 5 October or of 15 November. The row of the return carries the day the tax arises (src/app/ustva.ts).
 */
const performedInSeptember = (treatment: 'euReverseCharge' | 'thirdCountry', invoiceDate: string) =>
  foreignExpense(expenseTaxDate({ date: '2026-11-20', taxTreatment: treatment, serviceDate: '2026-09-20', invoiceDate }), treatment, 10_000);
const base = { method: 'accrual', permanentExtension: false } as const;
const none = { invoices: [], payments: [], expenses: [] } as const;

const euPayout = payoutRows({ id: 'p-eu', received: '2026-10-05', coveredEnd: '2026-09-30', amount: 123_456, treatment: 'reverseCharge', country: 'IE' });
const usPayout = payoutRows({ id: 'p-us', received: '2026-10-05', coveredEnd: '2026-09-30', amount: 123_456, treatment: 'notTaxable', country: 'US' });

export const scenarios: VatScenario[] = [
  {
    id: '11-regular-payout-eu',
    title: 'regular VAT: a payout of 1,234.56 € from a business in another EU state for September is a service not taxable in Germany: Kz 21 of September',
    reasoning:
      'The place of supply is where the recipient has its business (§ 3a Abs. 2 UStG), so the service is not taxable in Germany and the recipient owes the tax. The base goes to Kz 21 (line 35 of the form, § 18b Satz 1 Nr. 2) in the period of the performance (§ 18b Satz 3), ' +
      'here the month the payout covers, not the month the money arrived (October). The payout is the whole amount: no VAT inside.',
    sources: ['https://www.gesetze-im-internet.de/ustg_1980/__3a.html (Abs. 2)', 'https://www.gesetze-im-internet.de/ustg_1980/__18b.html (Satz 1 Nr. 2, Satz 3)', 'USt 1 A 2026, line 35'],
    input: { ...base, period: SEP, invoices: [euPayout.invoice], payments: [euPayout.payment], expenses: [] },
    expected: { euServices: { base: 123_456, shown: true }, taxable19: { base: 0 }, remainingPrepayment: { tax: 0 } },
  },
  {
    id: '11b-regular-payout-eu-month-received',
    title: 'the same payout is not in October, the month the money arrived',
    reasoning: 'See 11: § 18b Satz 3 UStG follows the performance, the instructions of the form for lines 35 say the same for payments on account ("im Voranmeldungszeitraum der Leistungsausführung").',
    sources: ['https://www.gesetze-im-internet.de/ustg_1980/__18b.html (Satz 3)', 'USt 1 A 2026, instructions for line 35'],
    input: { ...base, period: OCT, invoices: [euPayout.invoice], payments: [euPayout.payment], expenses: [] },
    expected: { euServices: { base: 0 } },
  },
  {
    id: '12-non-eu-payout',
    title: 'regular VAT: a payout of 1,234.56 € from a business outside the EU for September: Kz 45 of September, no Kz 21',
    reasoning:
      'The place of supply is outside Germany (§ 3a Abs. 2 UStG): not taxable. It is no service for which a recipient in another member state owes the tax, so not Kz 21 (line 35) but "Übrige nicht steuerbare Umsätze (Leistungsort nicht im Inland)" in Kz 45 (line 36). ' +
      'Accrual basis: the month of the performance. UNVERIFIED: on the cash basis the code follows the payment for Kz 45, as it does for invoices (see src/domain/ustva.ts).',
    sources: ['https://www.gesetze-im-internet.de/ustg_1980/__3a.html (Abs. 2)', 'USt 1 A 2026, line 36 and its instructions'],
    input: { ...base, period: SEP, invoices: [usPayout.invoice], payments: [usPayout.payment], expenses: [] },
    expected: { otherNotTaxable: { base: 123_456, shown: true }, euServices: { base: 0 }, remainingPrepayment: { tax: 0 } },
  },
  {
    id: '14-eu-reverse-charge-expense',
    title: 'regular VAT: a service from an EU supplier without VAT (99 € Developer Program): Kz 46/47 owed, Kz 67 deducted, net zero',
    reasoning:
      'For a service taxable in Germany under § 3a Abs. 2 UStG from a supplier in another EU state the recipient owes the tax (§ 13b Abs. 1 and Abs. 5 Satz 1). It arises at the end of the period of the performance (§ 13b Abs. 1; instructions for lines 30 to 32). ' +
      'The same tax is deductible (§ 15 Abs. 1 Satz 1 Nr. 4; line 41, Kz 67). 99.00 € at 19 % = 18.81 €: Kz 46 shows the base 99 €, Kz 47 the tax 18.81 €, Kz 67 the same 18.81 €, so line 37 and 41 cancel and the prepayment (Kz 83) is 0. ' +
      'The expense date stands for the day of the performance, because kontor stores only the day of the payment.',
    sources: [
      'https://www.gesetze-im-internet.de/ustg_1980/__13b.html (Abs. 1 and Abs. 5 Satz 1)',
      'https://www.gesetze-im-internet.de/ustg_1980/__15.html (Abs. 1 Satz 1 Nr. 4)',
      'USt 1 A 2026, lines 30, 37 and 41',
    ],
    input: { ...base, period: OCT, ...none, expenses: [foreignExpense('2026-10-16', 'euReverseCharge', 9_900)] },
    expected: {
      euReverseCharge: { base: 9_900, tax: 1_881, shown: true },
      inputTaxReverseCharge: { tax: 1_881, shown: true },
      inputTax: { tax: 0 },
      remainingPrepayment: { tax: 0 },
    },
    notices: [],
  },
  {
    id: '14b-small-business-reverse-charge-expense',
    title: 'small business: the same 99 € fee: the tax is owed, no input tax, an advance return for that period',
    reasoning:
      'A small business that owes tax under § 13b Abs. 5 has to file: "Voranmeldungen ... haben auch die Unternehmer ... abzugeben, die ausschließlich Steuer für Umsätze nach ... § 13b Absatz 5 ... zu entrichten haben" (§ 18 Abs. 4a Satz 1 UStG), only for the periods in which this tax is to be declared (Satz 2). ' +
      'The tax goes to lines 30 to 32 (instructions of the form). For the period of the small business scheme the business may not deduct input tax under § 15 (instructions, section on small businesses), so Kz 67 is 0 and Kz 83 is the 18.81 € to pay.',
    sources: ['https://www.gesetze-im-internet.de/ustg_1980/__18.html (Abs. 4a)', 'https://www.gesetze-im-internet.de/ustg_1980/__19.html (Abs. 1)', 'USt 1 A 2026, instructions for lines 30 to 32 and for the small business scheme'],
    input: { ...base, mode: 'smallBusiness', period: OCT, ...none, expenses: [foreignExpense('2026-10-16', 'euReverseCharge', 9_900, { smallBusiness: true })] },
    expected: {
      euReverseCharge: { base: 9_900, tax: 1_881, shown: true },
      inputTaxReverseCharge: { tax: 0, shown: false },
      taxable19: { shown: false },
      taxable7: { shown: false },
      inputTax: { shown: false },
      remainingPrepayment: { tax: 1_881, shown: true },
    },
    notices: [],
  },
  {
    id: '14c-small-business-days-in-a-regular-period',
    title: 'regular VAT today: the fee was paid on a day of the small business scheme: the tax is owed, no Kz 67',
    reasoning: 'Same rule as 14b for an expense of a day on which the business was a small business, inside a period that is declared with regular VAT (the quarter of the change).',
    sources: ['https://www.gesetze-im-internet.de/ustg_1980/__18.html (Abs. 4a)', 'USt 1 A 2026, instructions for the small business scheme'],
    input: { ...base, period: OCT, ...none, expenses: [foreignExpense('2026-10-16', 'euReverseCharge', 9_900, { smallBusiness: true })] },
    expected: { euReverseCharge: { base: 9_900, tax: 1_881 }, inputTaxReverseCharge: { tax: 0 }, remainingPrepayment: { tax: 1_881 } },
  },
  {
    id: '15-non-eu-supplier-expense',
    title: 'regular VAT: a service of 50.00 € from a supplier outside the EU, no VAT: Kz 84/85 owed and Kz 67 deducted',
    reasoning:
      'A service of a supplier established abroad that does not fall under § 13b Abs. 1: § 13b Abs. 2 Nr. 1 UStG, which is line 32 of the form ("Andere Leistungen", Kz 84 and 85). The recipient owes the tax (Abs. 5 Satz 1), deductible under § 15 Abs. 1 Satz 1 Nr. 4 (Kz 67). 50.00 € at 19 % = 9.50 €. ' +
      'The tax arises with the invoice, at the latest with the end of the month after the performance (§ 13b Abs. 2); the expense date stands for both.',
    sources: ['https://www.gesetze-im-internet.de/ustg_1980/__13b.html (Abs. 2 Nr. 1, Abs. 5)', 'https://www.gesetze-im-internet.de/ustg_1980/__15.html (Abs. 1 Satz 1 Nr. 4)', 'USt 1 A 2026, lines 32, 37 and 41'],
    input: { ...base, period: OCT, ...none, expenses: [foreignExpense('2026-10-17', 'thirdCountry', 5_000)] },
    expected: { otherReverseCharge: { base: 5_000, tax: 950, shown: true }, euReverseCharge: { shown: false }, inputTaxReverseCharge: { tax: 950 }, remainingPrepayment: { tax: 0 } },
  },
  {
    id: '15c-reverse-charge-at-the-reduced-rate',
    title: 'regular VAT: a service from an EU supplier that is taxed at 7 %: 100.00 € gives 7.00 € in Kz 47 and Kz 67',
    reasoning:
      'The recipient owes the tax at the rate that applies to the service (§ 12 UStG); kontor takes 19 % unless the person chooses 7 % from the receipt (#32). 100.00 € at 7 % = 7.00 €.',
    sources: ['https://www.gesetze-im-internet.de/ustg_1980/__12.html (Abs. 2)', 'https://www.gesetze-im-internet.de/ustg_1980/__13b.html (Abs. 5 Satz 1)', 'USt 1 A 2026, lines 30 and 41'],
    input: { ...base, period: OCT, ...none, expenses: [foreignExpense('2026-10-16', 'euReverseCharge', 10_000, { vatRate: R7 })] },
    expected: { euReverseCharge: { base: 10_000, tax: 700 }, inputTaxReverseCharge: { tax: 700 }, remainingPrepayment: { tax: 0 } },
  },
  {
    id: '16-13b-eu-period-of-the-service',
    title: '§ 13b, EU supplier: performed 20 September, invoice 5 October, paid 20 November: the tax belongs to Q3, the quarter of the service',
    reasoning: 'EU supplier: "entsteht die Steuer mit Ablauf des Voranmeldungszeitraums, in dem die Leistungen ausgeführt worden sind" (§ 13b Abs. 1). Neither the invoice nor the payment moves it.',
    sources: ['https://www.gesetze-im-internet.de/ustg_1980/__13b.html (Abs. 1)'],
    input: { ...base, period: Q3, ...none, expenses: [performedInSeptember('euReverseCharge', '2026-10-05')] },
    expected: { euReverseCharge: { base: 10_000, tax: 1_900, shown: true } },
  },
  {
    id: '16b-13b-eu-not-in-the-quarter-of-the-invoice',
    title: '§ 13b, EU supplier: the same service is not in Q4',
    reasoning: 'See 16.',
    sources: ['https://www.gesetze-im-internet.de/ustg_1980/__13b.html (Abs. 1)'],
    input: { ...base, period: Q4, ...none, expenses: [performedInSeptember('euReverseCharge', '2026-10-05')] },
    expected: { euReverseCharge: { base: 0, shown: false } },
  },
  {
    id: '16c-13b-abroad-month-of-the-invoice',
    title: '§ 13b, supplier abroad: performed 20 September, invoice 5 October: the tax belongs to October, the month of the invoice',
    reasoning: 'Supplier abroad: "mit Ausstellung der Rechnung, spätestens jedoch mit Ablauf des der Ausführung der Leistung folgenden Kalendermonats" (§ 13b Abs. 2). The invoice of 5 October comes before the end of October.',
    sources: ['https://www.gesetze-im-internet.de/ustg_1980/__13b.html (Abs. 2 Eingangssatz and Nr. 1)'],
    input: { ...base, period: OCT, ...none, expenses: [performedInSeptember('thirdCountry', '2026-10-05')] },
    expected: { otherReverseCharge: { base: 10_000, tax: 1_900, shown: true } },
  },
  {
    id: '16d-13b-abroad-end-of-the-next-month',
    title: '§ 13b, supplier abroad: performed 20 September, no invoice until 15 November: the tax belongs to October (the end of the month after the service), not November',
    reasoning: 'See 16c: "spätestens jedoch mit Ablauf des der Ausführung der Leistung folgenden Kalendermonats", here 31 October.',
    sources: ['https://www.gesetze-im-internet.de/ustg_1980/__13b.html (Abs. 2 Eingangssatz)'],
    input: { ...base, period: OCT, ...none, expenses: [performedInSeptember('thirdCountry', '2026-11-15')] },
    expected: { otherReverseCharge: { base: 10_000, tax: 1_900 } },
  },
  {
    id: '16e-13b-abroad-not-in-the-month-of-the-payment',
    title: '§ 13b, supplier abroad: the same service is not in November, the month of the invoice and the payment',
    reasoning: 'See 16d.',
    sources: ['https://www.gesetze-im-internet.de/ustg_1980/__13b.html (Abs. 2 Eingangssatz)'],
    input: { ...base, period: NOV, ...none, expenses: [performedInSeptember('thirdCountry', '2026-11-15')] },
    expected: { otherReverseCharge: { base: 0, shown: false } },
  },
  {
    id: '15b-domestic-payout-with-vat',
    title: 'regular VAT: a payout of 119.00 € from a German payer with 19 % inside is taxed: Kz 81 base 100.00 €, tax 19.00 €',
    reasoning: 'The VAT inside is owed (§ 13 Abs. 1 Nr. 1 UStG; line 13 of the form). The treatment is chosen by the person from the statement, never guessed. UNVERIFIED: that a payout from a German payer has no invoice of kontor behind it that would count twice.',
    sources: ['https://www.gesetze-im-internet.de/ustg_1980/__13.html (Abs. 1 Nr. 1)', 'USt 1 A 2026, line 13'],
    input: {
      ...base,
      period: OCT,
      invoices: [{ ...invoiceOf({ id: 'p-de', date: '2026-10-05' }, [{ net: 10_000 }]), source: 'payout' }],
      payments: [],
      expenses: [],
    },
    expected: { taxable19: { base: 10_000, tax: 1_900 }, remainingPrepayment: { tax: 1_900 } },
  },
];
