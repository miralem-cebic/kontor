import type { ReactNode } from 'react';
import { lineTotal, type DocumentLine, type DocumentTotals } from '../../domain/document';
import { blockTotal, documentBlocks } from '../../domain/lineGroups';
import type { VatNote } from '../../domain/invoice';
import { formatCents, formatQuantity } from '../../domain/money';
import { currentLang, t } from '../../i18n';
import { discountText, unitText } from '../../lib/labels';
import { Totals } from './LinesEditor';

// What the read-only views of an issued invoice and a finalized quote share: a fact of the document, and its lines with
// the totals.

export const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
  <>
    <dt>{label}</dt>
    <dd>{children}</dd>
  </>
);

/** The lines of an issued document in a table, with its totals and the note on VAT */
export function IssuedLines({ id, lines, totals, note }: { id: string; lines: readonly DocumentLine[]; totals: DocumentTotals; note: VatNote | null }) {
  const lang = currentLang();
  return (
    <section className="card" aria-labelledby={id}>
      <h2 id={id}>{t('lines.title')}</h2>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">{t('lines.name')}</th>
            <th scope="col" className="num">
              {t('lines.quantity')}
            </th>
            <th scope="col">{t('lines.unit')}</th>
            <th scope="col" className="num">
              {t('pdf.colPrice')}
            </th>
            <th scope="col" className="num">
              {t('pdf.colTotal')}
            </th>
          </tr>
        </thead>
        {documentBlocks(lines).map((block, b) => (
          <tbody key={b}>
            {block.group !== null && (
              <tr>
                <th scope="rowgroup" colSpan={5}>{`${block.pos} ${block.group}`}</th>
              </tr>
            )}
            {block.lines.map(({ line: l, index }) => (
              <tr key={index}>
                <td>
                  {l.name}
                  {l.description && <small className="f-hint issued-desc">{l.description}</small>}
                  {l.discount.kind !== 'none' && <small className="f-hint issued-desc">{`${t('lines.discount')} ${discountText(l.discount, lang)}`}</small>}
                </td>
                <td className="num">{formatQuantity(l.quantity, lang)}</td>
                <td>{unitText(l.unit)}</td>
                <td className="num">{formatCents(l.unitPrice, lang)}</td>
                <td className="num">{formatCents(lineTotal(l), lang)}</td>
              </tr>
            ))}
            {block.group !== null && (
              <tr className="issued-group-total">
                <td colSpan={4}>{t('lines.groupTotal', { title: block.group })}</td>
                <td className="num">{formatCents(blockTotal(block), lang)}</td>
              </tr>
            )}
          </tbody>
        ))}
      </table>
      <Totals totals={totals} note={note} />
    </section>
  );
}
