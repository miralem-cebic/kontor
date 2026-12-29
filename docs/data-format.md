# Datenformat von kontor

Dieses Dokument beschreibt, wie kontor die Daten einer Firma speichert. Es ist für dich gedacht, damit du deine Daten jederzeit ohne kontor lesen kannst (F12, „Exit at any time“). Der Ordner gehört dir: Er liegt auf deinem Rechner oder in deinem Cloud-Ordner, und kontor braucht keinen Server.

Die Entwicklerdetails (Migrationen, Prüfregeln, Zusammenführung) stehen in [DEVELOPMENT.md](../DEVELOPMENT.md).

## Der Ordner

Eine Firma hat einen Ordner. Er enthält diese Dateien und Unterordner:

| Pfad | Inhalt |
| --- | --- |
| `company.json` | Die Firma: Name, Anschrift, Kontakt, Steuerangaben, Konten, Einstellungen für Nummern und Fußzeile |
| `assets/` | Das Logo, benannt nach dem Anfang seiner Prüfsumme |
| `contacts/<id>.json` | Kunden und Lieferanten, je eine Datei |
| `items/<id>.json` | Artikel und Leistungen des Katalogs |
| `documents/<id>.json` | Angebote und Rechnungen, auch Entwürfe und Stornorechnungen |
| `documents/issued/<nummer>.pdf` | Das fertige PDF jeder ausgestellten Rechnung |
| `documents/issued/<nummer>.xml` | Die E-Rechnung (XRechnung) dazu, wenn die Angaben dafür reichen |
| `documents/quotes/<nummer>.pdf` | Das fertige PDF jedes abgeschlossenen Angebots |
| `payments/<id>.json` | Zahlungseingänge zu ausgestellten Rechnungen |
| `dunnings/<id>.json` | Mahnungen zu ausgestellten Rechnungen |
| `quoteStatus/<id>.json` | Die Entscheidung des Kunden zu einem Angebot (angenommen oder abgelehnt) |
| `expenses/<id>.json` | Ausgaben |
| `payouts/<id>.json` | Auszahlungen ohne eigene Rechnung (Apple, Google, Stripe, PayPal …) |
| `belege/<jahr>/<id>-<name>` | Die Belege zu den Ausgaben, als Datei kopiert |
| `numbering/<bereich>.json` | Der Zähler der Nummernkreise (Rechnungen, Angebote) |
| `audit/<JJJJ-MM>.jsonl` | Das Protokoll: eine JSON-Zeile je Vorgang, nur angehängt, jede mit der Prüfsumme der Zeile davor verkettet |
| `backups/<JJJJ-MM-TT>.jsonl.gz` | Die tägliche Sicherung aller Datensätze, siehe unten (ältere Versionen von kontor schrieben `backups/<JJJJ-MM-TT>.json`) |
| `.kontor/emergency-copy.key` | Ein zufälliger Schlüssel (32 Byte als 64 Hexziffern), mit dem kontor die Notfallkopie ungespeicherter Änderungen im Browser signiert. Versteckt, nicht im ZIP-Export; fehlt er, legt kontor einen neuen an |

Der Ordner `listen/` ist im ZIP-Export dabei; er liegt nicht im Firmenordner. Er enthält jede Liste als CSV-Datei, siehe unten.

Versteckte Dateien (sie beginnen mit einem Punkt) und Hilfsdateien von Sync-Programmen gehören nicht zum Datenbestand. Der Ordner `.kontor/` ist kontors eigene Ablage, keine Geschäftsdaten.

## Die Dateien

Die Datensätze sind JSON in UTF-8, jeder hat ein Feld `schemaVersion`; die aktuelle Version ist 20. PDFs, Belege und das Logo sind Dateien wie sie sind. Ältere Versionen werden beim Lesen auf die aktuelle gebracht, und ältere Versionen von kontor lehnen Dateien einer neueren Version ab, statt sie zu überschreiben.

Die wichtigsten Felder:

- **Firma** (`company.json`): `invoiceDefaults` enthält die Nummernmuster, `paymentTermDays`, den Freitext `footer` und `footerParts`: je `true` oder `false` für `address`, `phone` und `email`, ob die Fußzeile der Dokumente Name und Anschrift, Telefon und E-Mail zeigt. Steuernummer bzw. USt-IdNr. und Bankverbindung stehen immer darin.
- **Kontakte** (`contacts/`): `kind` (`company` oder `person`), `roles` (Kunde und/oder Lieferant), `name`, `customerNumber`, `address`, `contact` (E-Mail, Telefon), `vatId` (EU-USt-IdNr.), `leitwegId`, `paymentTermDays`, `language` (`de` oder `en`), `deletedAt`.
- **Artikel** (`items/`): `number`, `name`, `description`, `unit` (ein Code der UN/ECE-Empfehlung 20, zum Beispiel `HUR` für Stunde), `netPrice`, `vatRate`, `deletedAt`.
- **Dokumente** (`documents/`): `kind` (`quote` oder `invoice`), `customerId`, `date`, `lines` (Menge, Einheit, Preis je Einheit, Umsatzsteuersatz und `group`, der Titel der Gruppe, leer ohne Gruppe; aufeinanderfolgende Positionen mit demselben Titel bilden eine Gruppe), `discount`, bei Angeboten `groupTotalsOnly` (`true`, wenn das PDF für Positionen in Gruppen nur die Summen zeigt), bei Rechnungen `service`, `paymentTermDays`, `taxTreatment`, `accountId`, für eine Veranstaltung `serviceTime` (Beginn und Ende als `HH:MM`, oder `null`), `serviceLocation`, `ticketNumber`, `participant` (leer, wenn nicht angegeben) und `organiserId` (der Kontakt, der als Veranstalter auf der Rechnung steht, oder `null`); ausgestellte Dokumente haben `issued` mit Nummer, Zeitpunkt, Kopie der Stammdaten zu diesem Zeitpunkt (Unternehmen, Kunde, Konto und Veranstalter) der Prüfsumme des PDFs und `recordSha256`, der Prüfsumme (SHA-256) des Datensatzes selbst: über sein JSON mit sortierten Schlüsseln und ohne Leerraum, ohne `schemaVersion` und ohne `recordSha256`. Vor Version 20 ausgestellte Dokumente haben dort `null`. Ein ausgestelltes Dokument wird nur einmal geschrieben.
- **Zahlungen** (`payments/`): `invoiceId`, `date`, `amount`, `accountId`, `note`. Eine Zahlung ändert sich nicht; eine falsche wird als gelöscht markiert.
- **Mahnungen** (`dunnings/`): `invoiceId`, `level`, `date`, `open`, `interest`, `flatFee`, `fee`, `payBy`. Eine Mahnung ändert sich nicht.
- **Entscheidungen zu Angeboten** (`quoteStatus/`): `quoteId`, `decision` (`accepted` oder `declined`), `date`.
- **Ausgaben** (`expenses/`): `date` (der Tag der Zahlung), `supplier`, `supplierId` (der Kontakt des Lieferanten oder `null`), `reference` (Belegnummer des Lieferanten), `gross` (Brutto), `taxTreatment` (`domestic`, `euReverseCharge`, `thirdCountry` oder `noVat`; du wählst sie selbst, kontor rät sie nie), `vatRate` (bei `domestic` der Satz auf dem Beleg, bei `euReverseCharge` und `thirdCountry` der Satz der Steuer, die du nach § 13b UStG schuldest, bei `noVat` 0), `serviceDate` und `invoiceDate` (nur bei § 13b: der Tag der Leistung und das Datum der Rechnung, `null` heißt der Tag der Zahlung; sie bestimmen, in welche Voranmeldung die Steuer gehört), `category`, `accountId`, `note`, `receipt` (der Beleg, siehe unten).
- **Auszahlungen** (`payouts/`): `date` (der Tag des Zahlungseingangs), `accountId`, `amount` (in Cent), `payerId` (der Kontakt, der gezahlt hat), `period` (der abgedeckte Monat `JJJJ-MM`, kann leer sein), `taxTreatment` (`domesticTaxed`, `euB2bNotTaxable`, `thirdCountryB2bNotTaxable`, `smallBusiness` oder `platformCollectsVat`; du wählst sie selbst, kontor rät sie nie), `vatRate` (nur bei `domesticTaxed` ungleich 0), `statementUrl` (leer oder ein https-Link zur Abrechnung), `note`. Bei `domesticTaxed` ist die Umsatzsteuer im Betrag enthalten und nur der Nettobetrag ist Einnahme; bei allen anderen Behandlungen ist der ganze Betrag Einnahme. Die Auszahlungen sind eine Schätzung zur Orientierung und kommen noch nicht in die Umsatzsteuer-Voranmeldung.
- **Belege**: Ein Beleg in `expenses/` ist entweder `{ "kind": "file", "year", "name", "type", "size", "sha256" }` für eine Datei in `belege/<year>/<name>`, oder `{ "kind": "link", "url" }` für einen Link (nur http oder https). Eine Datei ist `application/pdf`, `image/png` oder `image/jpeg`.
- **Protokoll** (`audit/`): eine Zeile je Vorgang mit `at` (Zeitpunkt), `action` (zum Beispiel `issue`, `cancel`, `recordPayment`, `dunning`, `send`, `attachReceipt`, `bookPayout`), dem Dokument oder der Ausgabe und dem Gerät, auf dem der Vorgang geschah. Die Zeilen zum Ausstellen (`issue`, `cancel`, `issueQuote`) haben zusätzlich `recordSha256` und `totals` (`net`, `vat`, `gross` in Cent). Jede Zeile hat `prev`: die Prüfsumme (SHA-256) der Zeile davor, über das JSON mit sortierten Schlüsseln, auch über die Monatsdateien hinweg; die erste Zeile hat `null`. Wird eine Zeile geändert oder entfernt, passt `prev` der nächsten nicht mehr.
- **Nummern** (`numbering/`): der höchste Zähler je Schlüssel, und die letzten Reservierungen.

## Die tägliche Sicherung

Einmal am Tag schreibt kontor alle Datensätze nach `backups/<JJJJ-MM-TT>.jsonl.gz`, sobald die Seite nach dem Öffnen nichts mehr zu tun hat. Die Datei ist mit gzip gepackt; jedes Archivprogramm entpackt sie. Darin steht je Zeile ein JSON-Objekt: zuerst `{ "kind": "backup", "schemaVersion", "createdAt" }`, dann `{ "kind": "company", "record": … }` und je Datensatz eine Zeile `{ "kind": …, "record": … }` mit `contact`, `item`, `document`, `payment`, `dunning`, `quoteStatus`, `expense` oder `payout`. `record` ist der Datensatz wie in seiner Datei, ausgestellte Dokumente vollständig mit ihrer Kopie der Stammdaten.

kontor behält die neuesten 14 Sicherungen, solange sie zusammen höchstens 500 MB groß sind; die neueste bleibt immer. Ältere Sicherungen im Format `backups/<JJJJ-MM-TT>.json` (eine eingerückte JSON-Datei mit allen Datensätzen) zählen mit und werden ebenso entfernt. Kann die Sicherung nicht geschrieben werden, sagt die Seitenleiste das und bietet einen neuen Versuch an.

## Zahlen, Daten, Kennungen

- **Geldbeträge** sind ganze Zahlen in Cent. `1250` bedeutet 12,50 €.
- **Umsatzsteuersätze** sind Basispunkte: `1900` bedeutet 19 %, `700` bedeutet 7 %, `0` bedeutet 0 %.
- **Mengen** sind Tausendstel: `1500` bedeutet 1,5.
- **Daten** sind ISO-Daten `JJJJ-MM-TT`, Zeitpunkte sind ISO-Zeitstempel in UTC in genau dieser Form: `2026-10-31T10:00:00.000Z` (mit Millisekunden und `Z`). Andere Schreibweisen und Zeitpunkte, die mehr als ein Jahr nach der Uhr dieses Geräts liegen, werden beim Lesen abgelehnt.
- **Kennungen** (`id`, `customerId` und so weiter) sind UUIDs.
- **Dateien mit Prüfsumme**: Das PDF einer Rechnung, das PDF eines Angebots und jeder Beleg haben einen SHA-256-Wert im Datensatz, der zu der Datei passen muss.

## Die Listen als CSV

Im ZIP-Export liegt jede Liste im Ordner `listen/` als CSV-Datei: Kontakte, Artikel, Angebote, Rechnungen, Ausgaben und Auszahlungen. Die Dateien haben:

- Semikolon als Trennzeichen,
- Dezimalkomma bei Beträgen, ohne Tausendertrennzeichen,
- ISO-Daten,
- UTF-8 mit Byte-Order-Mark, damit Umlaute in Tabellenkalkulationen stimmen,
- Textzellen, die wie eine Formel aussehen könnten, mit einem Apostroph davor.

## Das Archiv

Der ZIP-Export enthält den Firmenordner so, wie er ist, auf oberster Ebene, dazu `listen/` mit den CSV-Dateien und eine Datei `LIESMICH.txt` mit einer kurzen Beschreibung. Jede Datei des Ordners steht unverändert im Archiv, außer einer Datei, deren Name Zeichen enthält, die manche Programme beim Entpacken als Pfad lesen (`\`, `:`, `..`, Steuerzeichen, Leerzeichen am Anfang oder Ende): Sie fehlt im Archiv, und `LIESMICH.txt` nennt sie. kontor fragt, wo die ZIP-Datei gespeichert werden soll, und schreibt sie direkt dorthin, auch für große Ordner: Mit mehr als 65.534 Dateien oder über 4 GB ist sie eine ZIP64-Datei (geprüft mit dem Archivprogramm von macOS, `unzip` und Python). PDFs und Bilder stehen ungepackt im Archiv, weil sie schon gepackt sind, ebenso sehr kleine Dateien. Kann der Browser die Datei nicht direkt schreiben, kommt das Archiv als Download; dann wird ein Ordner über 2 GB nicht exportiert, er lässt sich direkt kopieren.

## Was dieses Dokument nicht ist

Es ist keine Steuerberatung. Die Angaben in den Dateien sind Daten, die du selbst eingetragen hast; kontor prüft nur, dass sie zusammenpassen, nicht, dass sie steuerlich richtig sind.
