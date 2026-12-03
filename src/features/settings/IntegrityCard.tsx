import { useState } from 'react';
import { checkIntegrityNow } from '../../app/integrity';
import { openRepository } from '../../app/session';
import { t } from '../../i18n';
import { errorText } from '../../lib/labels';
import { showToast } from '../../store/appStore';

// Settings, app: the integrity check on demand (ADR 0009). Opening a company checks the records, which PDFs are there
// and the audit log; this also reads every PDF for its SHA-256. The findings go where the notice shows them.

export function IntegrityCard() {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    const result = await checkIntegrityNow(openRepository());
    setBusy(false);
    if (!result.ok) return showToast(t('integrity.checkFailed', { reason: errorText(result.error) }));
    const { issued, findings } = result.value;
    showToast(findings ? t('integrity.checkFound', { n: findings }) : t('integrity.checkOk', { n: issued }));
  };
  return (
    <div className="integrity-card">
      <p className="hint">{t('integrity.checkHint')}</p>
      <button type="button" className="btn" onClick={() => void run()} disabled={busy}>
        {busy ? t('integrity.checkBusy') : t('integrity.check')}
      </button>
    </div>
  );
}
