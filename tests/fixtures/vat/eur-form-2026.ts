// The lines of the "Anlage EÜR" 2026 that kontor fills (#34), copied from the official form and its instructions: BMF letter of
// 1 September 2026, "Standardisierte Einnahmenüberschussrechnung nach § 60 Absatz 4 EStDV; Anlage EÜR 2026"
// (GZ IV C 6 - S 2142/00024/010/001), read on 3 December 2026 from
// https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Einkommensteuer/2026-09-01-anlage-EUER-2026.pdf
// tests/unit/eur.test.ts compares the lines of `src/domain/tax/params/<year>.ts` with these, so a number that differs from
// the official form fails a test and does not reach a user. When the BMF publishes the form of a new year, add its lines.

export interface EurFormLine {
  /** The row ("Zeile") of the form */
  zeile: number;
  /** The Kennzahl printed beside the amount */
  kz: string;
  /** The label as printed on the form (shortened where the print wraps) */
  label: string;
}

export const EUR_FORM_2026: readonly EurFormLine[] = [
  { zeile: 12, kz: '111', label: 'Betriebseinnahmen als umsatzsteuerlicher Kleinunternehmer (nach § 19 Abs. 1 UStG) ohne Beträge laut Zeilen 18 bis 22' },
  { zeile: 13, kz: '119', label: 'davon nicht steuerbare Umsätze sowie Umsätze nach § 19 Abs. 2 Satz 1 Nr. 1 und 2 sowie Satz 2 UStG' },
  { zeile: 15, kz: '112', label: 'Umsatzsteuerpflichtige Betriebseinnahmen (ohne solche zum ermäßigten Steuersatz von 0 %)' },
  {
    zeile: 16,
    kz: '103',
    label: 'Betriebseinnahmen, die umsatzsteuerfrei (§ 4 UStG) oder nicht umsatzsteuerbar sind oder nach § 12 Abs. 3 UStG dem ermäßigten Steuersatz von 0 % unterliegen oder für die der Leistungsempfänger die Umsatzsteuer nach § 13b UStG schuldet',
  },
  { zeile: 17, kz: '140', label: 'Vereinnahmte Umsatzsteuer sowie Umsatzsteuer auf unentgeltliche Wertabgaben' },
  { zeile: 18, kz: '141', label: 'Vom Finanzamt erstattete und ggf. verrechnete Umsatzsteuer' },
  { zeile: 58, kz: '185', label: 'Gezahlte und nach § 15 UStG abziehbare Vorsteuerbeträge' },
  { zeile: 59, kz: '186', label: 'An das Finanzamt gezahlte und ggf. verrechnete Umsatzsteuer' },
];
