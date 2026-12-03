import { useMemo } from 'react';
import type { DocumentId } from '../../data/ids';
import { t } from '../../i18n';
import { integrityText } from '../../lib/labels';
import { useApp } from '../../store/appStore';

// On an issued invoice or a finalized quote: what the integrity check found about its record or its PDF (ADR 0009),
// so that a figure that no longer matches what the customer received is marked where it is shown.

export function IntegrityMark({ documentId }: { documentId: DocumentId }) {
  const all = useApp((s) => s.integrity);
  const findings = useMemo(() => all.filter((f) => 'documentId' in f && f.documentId === documentId), [all, documentId]);
  if (!findings.length) return null;
  return (
    <div className="note warn load-issues" role="status" aria-label={t('integrity.documentTitle')}>
      <p>
        <strong>{t('integrity.documentTitle')}</strong>
      </p>
      <ul>
        {findings.map((f) => (
          <li key={f.kind}>{integrityText(f)}</li>
        ))}
      </ul>
      <p>{t('integrity.documentText')}</p>
    </div>
  );
}
