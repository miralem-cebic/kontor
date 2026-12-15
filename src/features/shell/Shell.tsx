import { useState } from 'react';
import type { ImportKind } from '../../domain/import';
import { retryBackup, retrySave } from '../../app/session';
import { ErrorBoundary } from '../../components/ErrorBoundary';
import { Icon, type IconName } from '../../components/Icon';
import type { DocumentId } from '../../data/ids';
import { t, type MessageKey } from '../../i18n';
import { errorText } from '../../lib/labels';
import { useApp } from '../../store/appStore';
import { ContactsView } from '../contacts/ContactsView';
import { ExpensesView } from '../expenses/ExpensesView';
import { ImportView } from '../import/ImportView';
import { HomeView } from '../home/HomeView';
import { InvoicesView } from '../invoices/InvoicesView';
import { ItemsView } from '../items/ItemsView';
import { PayoutsView } from '../payouts/PayoutsView';
import { QuotesView } from '../quotes/QuotesView';
import { ReportsView } from '../reports/ReportsView';
import { SettingsView } from '../settings/SettingsView';
import { TaxesView } from '../taxes/TaxesView';
import { CompanySwitcher } from './CompanySwitcher';
import { UnsavedChanges } from './UnsavedChanges';

// The app frame: navigation on the left, the selected area on the right.
// Areas that come in later phases are listed, but disabled.

type View = 'home' | 'quotes' | 'invoices' | 'expenses' | 'payouts' | 'contacts' | 'items' | 'reports' | 'import' | 'taxes' | 'settings';

const AREAS: { key: MessageKey; icon: IconName; view?: View }[] = [
  { key: 'nav.dashboard', icon: 'home', view: 'home' },
  { key: 'nav.quotes', icon: 'quote', view: 'quotes' },
  { key: 'nav.invoices', icon: 'invoice', view: 'invoices' },
  { key: 'nav.expenses', icon: 'expense', view: 'expenses' },
  { key: 'payouts.nav', icon: 'payout', view: 'payouts' },
  { key: 'nav.contacts', icon: 'contacts', view: 'contacts' },
  { key: 'nav.items', icon: 'item', view: 'items' },
  { key: 'nav.reports', icon: 'chart', view: 'reports' },
  { key: 'nav.taxes', icon: 'tax', view: 'taxes' },
  { key: 'nav.tools', icon: 'tools' },
  { key: 'nav.settings', icon: 'settings', view: 'settings' },
];

export function Shell() {
  const [view, setView] = useState<View>('home');
  // "Create invoice" in a quote: the invoices open with a new invoice for it
  const [fromQuote, setFromQuote] = useState<DocumentId | null>(null);
  // the import of contacts or items: its view goes back to the list of that kind
  const [importKind, setImportKind] = useState<ImportKind>('contacts');
  const importInto = (kind: ImportKind) => {
    setFromQuote(null);
    setImportKind(kind);
    setView('import');
  };
  const open = (next: View) => {
    setFromQuote(null);
    setView(next);
  };
  const createInvoice = (quoteId: DocumentId) => {
    setFromQuote(quoteId);
    setView('invoices');
  };
  return (
    <div className="app">
      <ErrorBoundary name="sidebar">
        <nav className="side" aria-label={t('nav.label')}>
          <CompanySwitcher />
          <ul className="nav-list">
            {AREAS.map((a) => (
              <li key={a.key}>
                {a.view ? (
                  <button type="button" className={'nav' + (view === a.view ? ' on' : '')} aria-current={view === a.view ? 'page' : undefined} onClick={() => a.view && open(a.view)}>
                    <Icon n={a.icon} />
                    <span>{t(a.key)}</span>
                  </button>
                ) : (
                  <button type="button" className="nav" disabled aria-describedby="nav-soon">
                    <Icon n={a.icon} />
                    <span>{t(a.key)}</span>
                    <small className="soon">{t('nav.soon')}</small>
                  </button>
                )}
              </li>
            ))}
          </ul>
          <p id="nav-soon" className="visually-hidden">
            {t('nav.soonHint')}
          </p>
          <div className="sp" />
          <SaveStatus />
          <UnsavedChanges />
          <BackupStatus />
        </nav>
      </ErrorBoundary>
      <main className="main">
        <ErrorBoundary name="main">
          <MainView view={view} fromQuote={fromQuote} onCreateInvoice={createInvoice} importKind={importKind} onImport={importInto} onImported={() => setView(importKind === 'contacts' ? 'contacts' : 'items')} />
        </ErrorBoundary>
      </main>
    </div>
  );
}

function MainView({
  view,
  fromQuote,
  onCreateInvoice,
  importKind,
  onImport,
  onImported,
}: {
  view: View;
  fromQuote: DocumentId | null;
  onCreateInvoice: (quoteId: DocumentId) => void;
  importKind: ImportKind;
  onImport: (kind: ImportKind) => void;
  onImported: () => void;
}) {
  switch (view) {
    case 'home':
      return <HomeView />;
    case 'quotes':
      return <QuotesView onCreateInvoice={onCreateInvoice} />;
    case 'invoices':
      // a new key for every quote, so that the view starts again with its new invoice
      return <InvoicesView key={fromQuote ?? 'list'} fromQuote={fromQuote} />;
    case 'expenses':
      return <ExpensesView />;
    case 'payouts':
      return <PayoutsView />;
    case 'contacts':
      return <ContactsView onImport={() => onImport('contacts')} />;
    case 'items':
      return <ItemsView onImport={() => onImport('items')} />;
    case 'reports':
      return <ReportsView />;
    case 'import':
      return <ImportView key={importKind} kind={importKind} onDone={onImported} />;
    case 'taxes':
      return <TaxesView />;
    case 'settings':
      return <SettingsView />;
  }
}

/** Below the save status: today's backup could not be written (#93), with the reason; it can be tried again */
function BackupStatus() {
  const failed = useApp((s) => s.backupFailed);
  const [busy, setBusy] = useState(false);
  if (!failed) return null;
  const retry = async () => {
    setBusy(true);
    await retryBackup();
    setBusy(false);
  };
  return (
    <div className="save error" role="alert">
      <Icon n="alert" s={14} />
      <span>{t('backup.failed', { reason: errorText(failed) })}</span>
      <button type="button" className="btn sm" onClick={() => void retry()} disabled={busy}>
        {t('save.retry')}
      </button>
    </div>
  );
}

function SaveStatus() {
  const save = useApp((s) => s.save);
  if (save.state === 'error') {
    return (
      <div className="save error" role="alert">
        <Icon n="alert" s={14} />
        <span>{t('save.failed', { reason: errorText(save.kind) })}</span>
        <button type="button" className="btn sm" onClick={() => void retrySave()}>
          {t('save.retry')}
        </button>
      </div>
    );
  }
  return (
    <div className="save" role="status">
      {save.state === 'saving' ? t('save.saving') : t('save.saved')}
    </div>
  );
}
