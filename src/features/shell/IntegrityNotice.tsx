import { t } from '../../i18n';
import { integrityText } from '../../lib/labels';
import { useApp } from '../../store/appStore';

// What the integrity check found about issued documents, their PDFs and the audit log (ADR 0009). The figures are
// made from these files, so the notice stays on the overview, the reports and the tax aids like LoadIssuesNotice.

export function IntegrityNotice() {
  const findings = useApp((s) => s.integrity);
  if (!findings.length) return null;
  const title = t('integrity.title', { n: findings.length });
  return (
    <div className="note warn load-issues" role="status" aria-label={title}>
      <p>
        <strong>{title}</strong>
      </p>
      <p>{t('integrity.text')}</p>
      <p>{t('integrity.causes')}</p>
      <details>
        <summary>{t('loadIssues.files')}</summary>
        <ul>
          {findings.map((f) => (
            <li key={`${f.kind}:${f.file}:${'line' in f ? f.line : ''}`}>{integrityText(f)}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}
