import { t } from '../../i18n';
import { EurSection } from './EurSection';
import { UstvaSection } from './UstvaSection';
import { ZmSection } from './ZmSection';
import { IntegrityNotice } from '../shell/IntegrityNotice';
import { LoadIssuesNotice } from '../shell/LoadIssuesNotice';

// The taxes area: filling aids for returns. For now the advance VAT return (R1), the summary report (ZM, R8) and the lines of the
// Anlage EÜR for the VAT cases (#34); the income tax prepayments (R2) and the rest of the Anlage EÜR (R3) follow. Every figure is an
// estimate and a filling aid, not tax advice.

export function TaxesView() {
  return (
    <div className="page wide">
      <header className="top">
        <h1>{t('taxes.title')}</h1>
      </header>
      <p className="lead">{t('taxes.lead')}</p>
      <LoadIssuesNotice />
      <IntegrityNotice />
      <UstvaSection />
      <ZmSection />
      <EurSection />
    </div>
  );
}
