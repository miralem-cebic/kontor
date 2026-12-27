import { toCii } from '../data/export/cii';
import { err, ok, type Result } from '../data/result';
import type { InvoiceFile } from '../data/types';
import { toEInvoice, type EInvoiceProblem } from '../domain/einvoice/fromInvoice';
import type { EInvoice } from '../domain/einvoice/model';
import type { IssuedInfo } from '../domain/invoice';
import { tIn } from '../i18n';
import { serviceRow } from '../pdf/content';

// The e-invoice of an issued invoice (ADR 0005), in the language of the customer like its PDF. Not offered in the interface
// yet: an e-invoice that is sent has to be kept, so it is first written to documents/issued/ on issue, with its SHA-256
// in the record (see the roadmap, Phase 2).

/** Why there is no e-invoice: the invoice is a draft, or one of the reasons of the domain */
export type EInvoiceFailure = 'notIssued' | EInvoiceProblem;

/** The notes of the invoice (BT-22): its texts, and what of an event has no term of its own (ADR 0008) */
function notes(inv: InvoiceFile, { snapshot }: IssuedInfo): string[] {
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

export function eInvoiceOf(inv: InvoiceFile): Result<EInvoice, EInvoiceFailure[]> {
  const { issued } = inv;
  if (!issued) return err(['notIssued']);
  return toEInvoice({ content: inv, issued, isCancellation: inv.cancels !== null }, { notes: notes(inv, issued), discountReason: tIn(issued.snapshot.customer.language, 'pdf.discount') });
}

/** The XRechnung of an issued invoice as XML text */
export function eInvoiceXml(inv: InvoiceFile): Result<string, EInvoiceFailure[]> {
  const made = eInvoiceOf(inv);
  return made.ok ? ok(toCii(made.value)) : made;
}
