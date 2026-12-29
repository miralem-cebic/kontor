import { toCii } from '../data/export/cii';
import { ok, type Result } from '../data/result';
import type { InvoiceFile } from '../data/types';
import { toEInvoice, type EInvoiceProblem } from '../domain/einvoice/fromInvoice';
import type { EInvoice } from '../domain/einvoice/model';
import { vatNote, type IssuedInfo } from '../domain/invoice';
import { tIn } from '../i18n';
import { NOTE_KEY, serviceRow } from '../pdf/content';

// The e-invoice of an issued invoice or cancellation (ADR 0005), in the language of the customer like its PDF. It is made
// when the invoice is issued and written beside the PDF (app/issue.ts); what is downloaded or sent is that file.

/** The notes of the invoice (BT-22): its texts, and what of an event has no term of its own (ADR 0008) */
function notes(inv: InvoiceFile, { snapshot }: Pick<IssuedInfo, 'snapshot'>): string[] {
  const lang = snapshot.customer.language;
  const { organiser } = snapshot;
  const time = serviceRow(inv, lang);
  const organiserAddress = organiser?.address ? [organiser.address.street, `${organiser.address.postalCode} ${organiser.address.city}`.trim()] : [];
  return [
    inv.subject,
    inv.introText,
    inv.closingText,
    inv.serviceTime ? `${time.label}: ${time.value}` : '',
    inv.serviceLocation ? `${tIn(lang, 'pdf.serviceLocation')}: ${inv.serviceLocation}` : '',
    organiser ? `${tIn(lang, 'pdf.organiser')}: ${[organiser.name, organiser.nameLine2, ...organiserAddress].filter(Boolean).join(', ')}` : '',
  ].filter(Boolean);
}

/** `issued`: the number and the master data; on issue they are known before the record is written */
export function eInvoiceWith(inv: InvoiceFile, issued: Pick<IssuedInfo, 'number' | 'snapshot'>): Result<EInvoice, EInvoiceProblem[]> {
  const { company, customer } = issued.snapshot;
  const note = vatNote(inv.taxTreatment, company.tax.vat.kind === 'smallBusiness');
  return toEInvoice(
    { content: inv, issued, cancels: inv.cancels },
    { notes: notes(inv, issued), discountReason: tIn(customer.language, 'pdf.discount'), vatNote: note ? tIn(customer.language, NOTE_KEY[note]) : '' },
  );
}

/** The XRechnung of an invoice as the bytes of its XML file (UTF-8) */
export function makeXRechnung(inv: InvoiceFile, issued: Pick<IssuedInfo, 'number' | 'snapshot'>): Result<Uint8Array, EInvoiceProblem[]> {
  const made = eInvoiceWith(inv, issued);
  return made.ok ? ok(new TextEncoder().encode(toCii(made.value))) : made;
}
