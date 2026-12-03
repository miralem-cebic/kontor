# 0008: Event details and the organiser block on invoices

- Status: Accepted
- Date: 2026-12-03
- Issues: [#48](https://github.com/miralem-cebic/kontor/issues/48) (F32), [#49](https://github.com/miralem-cebic/kontor/issues/49) (F33)

## Context

The service of an invoice was a date or a period (`ServicePeriod`, § 14 Abs. 4 Nr. 6 UStG). An invoice for an event needs more: the time and the place, for example "Donnerstag, 26. Nov. 2026 um 09:00 bis Freitag, 27. Nov. 2026 um 16:00 in Wertheim", plus a ticket number and the name of the participant. All of this had to be typed into the line description.

The sample invoice of the issues comes from an event platform that issues it "im Namen und Auftrag des Veranstalters" and prints a block "Veranstalter dieses Events" with the organiser's address and VAT ID. kontor has one issuer, the company in `company.json`, and no field for another party.

An invoice may be issued by a third party in the name and on behalf of the supplier (§ 14 Abs. 2 Satz 4 UStG). The supplier's name, address and tax number or VAT ID are mandatory content (§ 14 Abs. 4 Nr. 1 and 2 UStG). Whether a given case is such an invoice, who the supplier is, and which wording it needs is a tax question. kontor gives no tax advice (see `CLAUDE.md`), and these points were read from the law text, not checked by a tax advisor.

## Decision

### Time, place, ticket and participant (F32)

- Own optional fields, not free text: `serviceTime` (`{ start, end }` as `HH:MM`, or `null`), `serviceLocation`, `ticketNumber` and `participant` (empty when not given) on `InvoiceContent`. A field can be printed, searched and later mapped to the e-invoice; free text in a line cannot.
- On invoices only. A quote has no date of service, so a time has nothing to join. An invoice made from a quote starts with the fields empty.
- The start time is on the date of the service (the first day of a period), the end time on the same date (the last day of a period), as in the example of the issue. An end time needs a start time; on a single day the end comes after the start.
- The ticket number and the participant are one field each on the invoice, not per line. Several participants are written into the one field.
- The PDF prints them in the information block: the time joins the date or period of the service ("26.11.2026, 09:00–16:00 Uhr", "26.11.2026, 09:00 Uhr – 27.11.2026, 16:00 Uhr"), followed by "Ort", "Ticket-Nr." and "Teilnehmer", each only when filled. The label is "Ort", not "Leistungsort", so it does not read as a statement about the place of supply (§ 3a UStG).
- A cancellation repeats them, since it names the same service; the invoice list searches the participant and the ticket number.

### The organiser block (F33)

- An invoice may name an organiser: any contact, whatever its roles (`organiserId`, `null` when none). It is chosen in the card "Veranstaltung" of the invoice form.
- The PDF prints a block "Veranstalter" ("Organiser") with the contact's name lines, address (with the country when it is abroad) and VAT ID, between the introduction and the lines. The contact person is left out: the block names a party, it is not addressed to anyone.
- The organiser changes nothing else. The issuer, the sender line, the footer, the totals, the tax treatment, the number range and every report stay those of the company. The invoice counts as the company's invoice everywhere, as before.
- kontor prints no legal wording of its own. The form says that the user or their tax advisor checks whether the invoice may be issued on behalf of the organiser and which sentence it needs (for example "im Namen und Auftrag des Veranstalters"), and the user writes that sentence into the introduction.
- Issuing copies the organiser's contact profile into the snapshot (`issued.snapshot.organiser`, ADR 0004), so a later change of the contact does not change the issued invoice or its PDF. A deleted organiser keeps a draft from being issued (`organiserRemoved`). A cancellation keeps the organiser and the snapshot of its invoice. A quote's snapshot has no organiser.

### Format

- One schema change for both, version 19: invoices of version 18 get the four fields empty and `organiserId: null`; the snapshot of an issued invoice or a finalized quote gets `organiser: null`, because its PDF was made without one. The PDF and its hash are not touched.

### The e-invoice (Phase 2, ADR 0005)

The e-invoice is not built yet. When it is, the fields map to EN 16931 like this:

| kontor | EN 16931 |
| --- | --- |
| `service` | BT-72 (a date), or BG-14 with BT-73 and BT-74 (a period), as before |
| `serviceTime` | no term for a time of day: an invoice note (BT-22) |
| `serviceLocation` | an invoice note (BT-22): the deliver-to address (BG-15) needs a country code (BR-57), which free text does not have |
| `ticketNumber` | the invoiced object identifier (BT-18) |
| `participant` | the deliver-to party name (BT-70) |
| organiser | an invoice note (BT-22); the seller (BG-4) stays the company |

## Consequences

- An event invoice no longer needs its details in the line description, and they look the same on every invoice.
- The fields are empty for everyone who does not invoice events, and nothing changes on their invoices. The form has one more card.
- The organiser block is a printed block only. An invoice in which the organiser is the seller, with its VAT, its number range and its turnover outside the company's own figures, is not supported; building it needs the tax check that issue #49 asks for, and a decision of its own.
- The snapshot of an issued document has one more field, so every place that makes a snapshot or a PDF source has to say whether there is an organiser.

## Alternatives considered

- **Free text in the line description (the state before):** no schema change, but nothing can be printed in its place, searched or mapped to the e-invoice.
- **The fields on each line:** fits an invoice with several events or participants, but makes every line longer for a rare case. One invoice per event and participant is the common case of the sample.
- **The organiser typed into the invoice (name, address, VAT ID as text):** no contact needed, but the same organiser would be typed again for every invoice. A contact is chosen once and kept in the snapshot.
- **A sentence "im Namen und Auftrag des Veranstalters" printed by kontor:** would be a statement about the tax case that kontor cannot check.
