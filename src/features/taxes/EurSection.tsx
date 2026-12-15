import { useMemo, useState } from 'react';
import { eurPdfSource, saveFillingAidPdf } from '../../app/fillingAidPdf';
import { buildEur, eurBookingLabel, eurCopyValue, eurLineText, eurShownLines, exportEurCsv } from '../../app/eur';
import { SelectField } from '../../components/Field';
import { isoDateOf } from '../../domain/dates';
import type { EurLine } from '../../domain/eur';
import { formatCents } from '../../domain/money';
import { currentLang, t, type MessageKey } from '../../i18n';
import { showToast, useApp } from '../../store/appStore';
import { copyText } from './copy';

// The lines of the Anlage EÜR for the VAT cases (#34): the income by the line of its VAT, the input tax paid and the VAT paid to
// or refunded by the tax office, each with a copy button and the bookings behind it. A filling aid and an estimate, not tax advice.

const ASSUMPTIONS: readonly MessageKey[] = ['eur.assume.income', 'eur.assume.smallBusiness', 'eur.assume.reverseCharge', 'eur.assume.returns'];
const NOT_COVERED: readonly MessageKey[] = ['eur.notCovered.otherLines', 'eur.notCovered.annualReturn', 'eur.notCovered.extension', 'eur.notCovered.refunds'];

const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

export function EurSection() {
  const company = useApp((s) => s.company);
  const documents = useApp((s) => s.documents);
  const payments = useApp((s) => s.payments);
  const expenses = useApp((s) => s.expenses);
  const payouts = useApp((s) => s.payouts);
  const contacts = useApp((s) => s.contacts);
  const today = isoDateOf(new Date());
  const thisYear = Number(today.slice(0, 4));
  const [year, setYear] = useState(thisYear);
  const result = useMemo(() => buildEur(company, documents, payments, expenses, year, today, { payouts, contacts }), [company, documents, payments, expenses, year, today, payouts, contacts]);
  if (!company || !result) return null;
  const lang = currentLang();
  const small = company.tax.vat.kind === 'smallBusiness';
  const sources = { documents, expenses, payouts, contacts, payments };

  return (
    <section className="card" aria-label={t('eur.title')}>
      <h2>{t('eur.title')}</h2>
      <div className="note">
        <p>{t('eur.estimate')}</p>
      </div>
      <p>{t('eur.intro')}</p>
      <div className="f-row">
        <SelectField label={t('eur.year')} value={String(year)} options={range(thisYear - 3, thisYear).map((y) => ({ value: String(y), label: String(y) }))} onChange={(y) => setYear(Number(y))} />
      </div>
      {result.formYear !== year && (
        <p className="note warn" role="note">
          {t('eur.otherForm', { form: result.formYear, year })}
        </p>
      )}

      <table className="table">
        <caption className="visually-hidden">{t('eur.tableTitle', { year })}</caption>
        <thead>
          <tr>
            <th scope="col">{t('eur.col.zeile')}</th>
            <th scope="col">{t('eur.col.kz')}</th>
            <th scope="col">{t('eur.col.description')}</th>
            <th scope="col" className="num">
              {t('eur.col.amount')}
            </th>
          </tr>
        </thead>
        <tbody>
          {eurShownLines(result, small).map((l) => (
            <tr key={l.id}>
              <td>{l.zeile}</td>
              <td>
                <strong>{l.kz}</strong>
              </td>
              <td>
                {eurLineText(l.id)}
                <Bookings line={l} lang={lang} label={(b) => eurBookingLabel(b, sources)} />
              </td>
              <td className="num">
                <span className="ustva-value">
                  {formatCents(l.amount, lang)}
                  <button type="button" className="btn sm ghost" aria-label={t('eur.copy', { kz: l.kz, value: eurCopyValue(l.amount) })} onClick={() => void copyText(eurCopyValue(l.amount))}>
                    {t('ustva.copy')}
                  </button>
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="card-actions">
        <button type="button" className="btn" onClick={() => exportEurCsv(result, small)}>
          {t('eur.exportCsv')}
        </button>
        <button type="button" className="btn" onClick={() => void saveFillingAidPdf(eurPdfSource(result, company, today)).catch(() => showToast(t('error.other')))}>
          {t('fillingAid.exportPdf')}
        </button>
      </div>

      {result.notices.map((n) => (
        <div key={n.code} className="note" role="status">
          <p>{t('eur.notice.payoutPlatformVat', { n: n.count, amount: formatCents(n.amount, lang) })}</p>
        </div>
      ))}

      <h3>{t('ustva.assumptions.title')}</h3>
      <ul>
        {ASSUMPTIONS.map((k) => (
          <li key={k}>{t(k)}</li>
        ))}
      </ul>
      <h3>{t('ustva.notCovered.title')}</h3>
      <ul>
        {NOT_COVERED.map((k) => (
          <li key={k}>{t(k)}</li>
        ))}
      </ul>
    </section>
  );
}

/** The payments, payouts, expenses and returns behind an amount; the list is built only when it is opened */
function Bookings({ line, lang, label }: { line: EurLine; lang: 'de' | 'en'; label: (b: EurLine['bookings'][number]) => string }) {
  const [open, setOpen] = useState(false);
  if (line.bookings.length === 0) return null;
  return (
    <details className="ustva-bookings" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{t('ustva.bookings.title', { n: line.bookings.length })}</summary>
      {open && (
        <ul>
          {line.bookings.map((b) => (
            <li key={`${b.kind}-${b.id}`}>
              {t(`eur.booking.${b.kind}` as MessageKey, { label: label(b) })}: {formatCents(b.amount, lang)}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
