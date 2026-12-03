import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Row, SelectField, TextArea, TextField } from '../../components/Field';
import { Icon } from '../../components/Icon';
import { ShowMore, usePaged } from '../../components/Paging';
import { ExportCsvButton } from '../export/ExportCsvButton';
import type { ExpenseId } from '../../data/ids';
import type { ExpenseFile } from '../../data/types';
import { byContactName } from '../../domain/contact';
import { isIsoDate, isoDateOf } from '../../domain/dates';
import {
  draftFromExpense,
  emptyExpenseDraft,
  EXPENSE_LIMITS,
  EXPENSE_TAX_TREATMENTS,
  expenseMatches,
  expenseTaxDate,
  expenseTaxEffect,
  expenseVat,
  expenseWarnings,
  isReverseCharge,
  readExpense,
  REVERSE_CHARGE_RATES,
  type ExpenseDraft,
  type ExpenseField,
  type ExpenseFieldError,
  type ExpenseTaxTreatment,
} from '../../domain/expense';
import { cents, formatCents, formatRate, parseCents } from '../../domain/money';
import { VAT_RATES } from '../../domain/vat';
import { currentLang, t } from '../../i18n';
import { accountDetail, accountName, expenseTreatmentText, expenseWarningText, fieldError } from '../../lib/labels';
import { addExpense, deleteExpense, showToast, updateExpense, useApp } from '../../store/appStore';
import { payerCountry } from '../../app/ustva';
import { smallBusinessOn } from '../../app/vatStatus';
import { formatDate } from '../documents/common';
import { ReceiptCard } from './ReceiptCard';

// The expenses: a searchable list, and a form for a new or an existing expense. The form edits a draft; only "Save"
// puts the checked expense into the store (and the persister writes it). A receipt is not part of this version.

type Mode = { kind: 'list' } | { kind: 'new' } | { kind: 'edit'; id: ExpenseId };

/** Newest first, then by supplier */
const byNewest = (a: ExpenseFile, b: ExpenseFile): number => b.date.localeCompare(a.date) || a.supplier.localeCompare(b.supplier, 'de', { sensitivity: 'base' });

export function ExpensesView() {
  const [mode, setMode] = useState<Mode>({ kind: 'list' });
  const back = () => setMode({ kind: 'list' });
  switch (mode.kind) {
    case 'list':
      return <ExpenseList onNew={() => setMode({ kind: 'new' })} onOpen={(id) => setMode({ kind: 'edit', id })} />;
    case 'new':
      return <ExpenseEditor expense={null} onDone={back} />;
    case 'edit':
      return <EditExisting id={mode.id} onDone={back} />;
  }
}

function EditExisting({ id, onDone }: { id: ExpenseId; onDone: () => void }) {
  const expense = useApp((s) => s.expenses.get(id));
  // deleted or gone (for example merged away from another device): back to the list
  useEffect(() => {
    if (!expense || expense.deletedAt) onDone();
  }, [expense, onDone]);
  return expense && !expense.deletedAt ? <ExpenseEditor key={id} expense={expense} onDone={onDone} /> : null;
}

/* ---------- List ---------- */

function ExpenseList({ onNew, onOpen }: { onNew: () => void; onOpen: (id: ExpenseId) => void }) {
  const all = useApp((s) => s.expenses);
  const [query, setQuery] = useState('');
  // typing stays responsive: the list follows the search box when React has time for it (#89)
  const search = useDeferredValue(query);
  const searchId = useId();
  const table = useRef<HTMLTableElement>(null);
  const lang = currentLang();
  const active = useMemo(() => [...all.values()].filter((e) => !e.deletedAt).sort(byNewest), [all]);
  const shown = useMemo(() => active.filter((e) => expenseMatches(e, search)), [active, search]);
  const page = usePaged(shown, search);

  return (
    <div className="page wide">
      <header className="top">
        <h1>{t('expenses.title')}</h1>
        <span className="sp" />
        <ExportCsvButton kind="expenses" />
        <button type="button" className="btn primary" onClick={onNew}>
          <Icon n="plus" s={14} />
          {t('expenses.new')}
        </button>
      </header>
      {active.length === 0 ? (
        <p className="empty">{t('expenses.empty')}</p>
      ) : (
        <>
          <div className="list-tools">
            <label className="visually-hidden" htmlFor={searchId}>
              {t('expenses.search')}
            </label>
            <input id={searchId} className="search-in" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('expenses.searchPlaceholder')} />
          </div>
          {shown.length === 0 ? (
            <p className="empty" role="status">
              {t('expenses.noMatch')}
            </p>
          ) : (
            <>
              <table className="table" ref={table}>
                <caption className="visually-hidden">{t('expenses.count', { n: shown.length })}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('expenses.colDate')}</th>
                    <th scope="col">{t('expenses.colSupplier')}</th>
                    <th scope="col">{t('expenses.colCategory')}</th>
                    <th scope="col" className="num">
                      {t('expenses.colGross')}
                    </th>
                    <th scope="col" className="num">
                      {t('expenses.colVat')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {page.rows.map((e) => (
                    <tr key={e.id}>
                      <td>{formatDate(e.date)}</td>
                      <td>
                        <button type="button" className="row-link" onClick={() => onOpen(e.id)}>
                          <span>
                            {e.supplier}
                            {e.reference && <small>{e.reference}</small>}
                          </span>
                        </button>
                      </td>
                      <td>{e.category}</td>
                      <td className="num">{formatCents(e.gross, lang)}</td>
                      <td className="num">{e.taxTreatment === 'domestic' ? formatCents(expenseVat(e), lang) : '–'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <ShowMore table={table} shown={page.rows.length} total={shown.length} onMore={page.showMore} />
            </>
          )}
        </>
      )}
    </div>
  );
}

/* ---------- Form ---------- */

function ExpenseEditor({ expense, onDone }: { expense: ExpenseFile | null; onDone: () => void }) {
  const company = useApp((s) => s.company);
  const contacts = useApp((s) => s.contacts);
  const documents = useApp((s) => s.documents);
  const lang = currentLang();
  const accounts = company?.bank.accounts ?? [];
  const activeAccounts = accounts.filter((a) => !a.deletedAt);
  const [draft, setDraft] = useState<ExpenseDraft>(() => (expense ? draftFromExpense(expense, lang) : emptyExpenseDraft(isoDateOf(new Date()), company?.bank.defaultAccountId ?? '')));
  const [errors, setErrors] = useState<readonly ExpenseFieldError[]>([]);
  const [checked, setChecked] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => heading.current?.focus(), []);

  // the suppliers among the active contacts; the expense's own contact stays selectable when it is gone, and the check then asks for another
  const suppliers = [...contacts.values()].filter((c) => c.roles.supplier && !c.deletedAt);
  const check = (d: ExpenseDraft) =>
    readExpense(
      d,
      lang,
      activeAccounts.map((a) => a.id),
      suppliers.map((c) => c.id),
    );
  const set = (patch: Partial<ExpenseDraft>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    if (checked) {
      const r = check(next);
      setErrors(r.ok ? [] : r.error);
    }
  };
  const e = (f: ExpenseField) => fieldError(errors, f);

  // what the treatment means, shown as soon as the amount can be read (#32): the VAT inside a domestic amount, the tax owed under
  // § 13b with the day it arises, and for a small business on that day that it deducts nothing and, for § 13b, files a return
  const typed = parseCents(draft.gross, lang);
  const amount = typed !== null && typed > 0 ? typed : null;
  const treatment = draft.taxTreatment === '' ? null : draft.taxTreatment;
  const dateOrNull = (v: string) => (isIsoDate(v) ? v : null);
  const taxDate = treatment && isIsoDate(draft.date) ? expenseTaxDate({ date: draft.date, taxTreatment: treatment, serviceDate: dateOrNull(draft.serviceDate), invoiceDate: dateOrNull(draft.invoiceDate) }) : null;
  const smallOnTaxDate = company && taxDate ? smallBusinessOn(company, documents.values())(taxDate) : company?.tax.vat.kind === 'smallBusiness';
  const effect = treatment && amount !== null ? expenseTaxEffect({ gross: amount, taxTreatment: treatment, vatRate: draft.vatRate }, smallOnTaxDate) : null;
  const vatHint =
    treatment === 'domestic' && amount !== null
      ? smallOnTaxDate
        ? t('expenses.grossHintSmallBusiness')
        : t('expenses.grossHintVat', { vat: formatCents(expenseVat({ gross: amount, taxTreatment: treatment, vatRate: draft.vatRate }), lang) })
      : t('expenses.grossHint');
  const supplierContact = draft.supplierId ? [...contacts.values()].find((c) => c.id === draft.supplierId) : undefined;
  const warnings = treatment ? expenseWarnings({ taxTreatment: treatment }, supplierContact ? { country: payerCountry(supplierContact), vatId: supplierContact.vatId } : null) : [];

  const save = () => {
    const r = check(draft);
    if (!r.ok) {
      setChecked(true);
      setErrors(r.error);
      requestAnimationFrame(() => {
        const el = document.querySelector('.expense-form [aria-invalid="true"]');
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) el.focus();
      });
      return;
    }
    if (expense) updateExpense(expense.id, r.value);
    else addExpense(r.value);
    showToast(t('expenses.saved', { supplier: r.value.supplier }));
    onDone();
  };

  const remove = () => {
    if (!expense) return;
    deleteExpense(expense.id);
    showToast(t('expenses.deleted', { supplier: expense.supplier }));
    onDone();
  };

  const treatmentOptions: { value: ExpenseTaxTreatment | ''; label: string }[] = [{ value: '', label: t('expenses.taxTreatmentChoose') }, ...EXPENSE_TAX_TREATMENTS.map((v) => ({ value: v, label: expenseTreatmentText(v) }))];
  const rateOptions = VAT_RATES.map((r) => ({ value: String(r), label: formatRate(r, lang) }));
  const reverseChargeRateOptions = REVERSE_CHARGE_RATES.map((r) => ({ value: String(r), label: formatRate(r, lang) }));
  const supplierOptions = [
    { value: '', label: t('expenses.supplierContactNone') },
    ...[...contacts.values()]
      .filter((c) => (c.roles.supplier && !c.deletedAt) || c.id === draft.supplierId)
      .sort(byContactName)
      .map((c) => ({ value: c.id as string, label: c.deletedAt || !c.roles.supplier ? t('expenses.supplierContactGone', { name: c.name }) : c.name })),
  ];
  const pickSupplier = (supplierId: string) => {
    const picked = [...contacts.values()].find((c) => c.id === supplierId);
    // the name of the picked contact goes into the supplier field, where the person sees it and can change it
    set(picked ? { supplierId, supplier: picked.name } : { supplierId });
  };
  const pickRate = (v: string) => {
    const vatRate = VAT_RATES.find((r) => String(r) === v);
    if (vatRate !== undefined) set({ vatRate });
  };
  // a removed account stays selectable, so that the expense shows it; the check then asks for another one
  const accountOptions = [
    { value: '', label: t('expenses.accountNone') },
    ...accounts
      .filter((a) => !a.deletedAt || a.id === draft.accountId)
      .map((a) => ({ value: a.id, label: a.deletedAt ? t('invoices.accountRemoved', { name: accountName(a) }) : `${accountName(a)} · ${accountDetail(a)}` })),
  ];
  const title = expense ? expense.supplier : t('expenses.new');

  return (
    <div className="page with-panel">
      <header className="top">
        <button type="button" className="icon-btn" onClick={onDone} aria-label={t('expenses.backToList')}>
          <Icon n="chevL" />
        </button>
        <h1 ref={heading} tabIndex={-1}>
          {title}
        </h1>
      </header>
      <div className="split">
        <form
          className="form expense-form"
          noValidate
          onSubmit={(ev) => {
            ev.preventDefault();
            save();
          }}
        >
          <section className="card" aria-label={title}>
            <Row>
              <TextField className="w-date" type="date" label={t('expenses.date')} hint={t('expenses.dateHint')} value={draft.date} onChange={(date) => set({ date })} error={e('date')} required />
              <TextField label={t('expenses.gross')} hint={vatHint} value={draft.gross} onChange={(gross) => set({ gross })} error={e('gross')} required inputMode="decimal" maxLength={20} />
            </Row>
            <Row>
              <TextField label={t('expenses.supplier')} hint={t('expenses.supplierHint')} value={draft.supplier} onChange={(supplier) => set({ supplier })} error={e('supplier')} required maxLength={EXPENSE_LIMITS.supplier} />
              <SelectField label={t('expenses.supplierContact')} hint={t('expenses.supplierContactHint')} value={draft.supplierId} options={supplierOptions} onChange={pickSupplier} error={e('supplierId')} />
            </Row>
            <Row>
              <TextField className="w-num" label={t('expenses.reference')} hint={t('expenses.referenceHint')} value={draft.reference} onChange={(reference) => set({ reference })} error={e('reference')} maxLength={EXPENSE_LIMITS.reference} />
              <TextField label={t('expenses.category')} hint={t('expenses.categoryHint')} value={draft.category} onChange={(category) => set({ category })} error={e('category')} maxLength={EXPENSE_LIMITS.category} />
            </Row>
            <Row>
              <SelectField<ExpenseTaxTreatment | ''>
                label={t('expenses.taxTreatment')}
                hint={t('expenses.taxTreatmentHint')}
                value={draft.taxTreatment}
                options={treatmentOptions}
                onChange={(taxTreatment) => set({ taxTreatment })}
                error={e('taxTreatment')}
                required
              />
              {treatment === 'domestic' && <SelectField label={t('expenses.vatRate')} value={String(draft.vatRate)} options={rateOptions} onChange={pickRate} />}
              {treatment && isReverseCharge(treatment) && (
                <SelectField label={t('expenses.reverseChargeRate')} hint={t('expenses.reverseChargeRateHint')} value={String(draft.vatRate)} options={reverseChargeRateOptions} onChange={pickRate} error={e('vatRate')} />
              )}
            </Row>
            <details className="expense-flow">
              <summary>{t('expenses.flowTitle')}</summary>
              <ul>
                <li>{t('expenses.flowDomestic')}</li>
                <li>{t('expenses.flowEu')}</li>
                <li>{t('expenses.flowThirdCountry')}</li>
                <li>{t('expenses.flowNoVat')}</li>
              </ul>
              <p>{t('expenses.flowNote')}</p>
            </details>
            {treatment && isReverseCharge(treatment) && (
              <Row>
                <TextField className="w-date" type="date" label={t('expenses.serviceDate')} hint={t('expenses.serviceDateHint')} value={draft.serviceDate} onChange={(serviceDate) => set({ serviceDate })} error={e('serviceDate')} />
                <TextField className="w-date" type="date" label={t('expenses.invoiceDate')} hint={t('expenses.invoiceDateHint')} value={draft.invoiceDate} onChange={(invoiceDate) => set({ invoiceDate })} error={e('invoiceDate')} />
              </Row>
            )}
            {effect && effect.owed > 0 && (
              <p className="note" role="note">
                <span>{t(effect.returnRequired ? 'expenses.owedSmallBusiness' : 'expenses.owedRegular', { tax: formatCents(effect.owed, lang), rate: formatRate(draft.vatRate, lang), base: formatCents(amount ?? cents(0), lang) })}</span>
                {taxDate && <span>{t('expenses.owedArises', { date: formatDate(taxDate) })}</span>}
                {effect.returnRequired && <strong>{t('expenses.returnRequired')}</strong>}
              </p>
            )}
            {warnings.map((w) => (
              <p key={w} className="note warn" role="alert">
                {expenseWarningText(w)}
              </p>
            ))}
            <SelectField label={t('expenses.account')} value={draft.accountId} options={accountOptions} onChange={(accountId) => set({ accountId })} error={e('accountId')} />
            <TextArea label={t('expenses.note')} value={draft.note} onChange={(note) => set({ note })} error={e('note')} maxLength={EXPENSE_LIMITS.note} />
          </section>

          <div className="card-actions">
            <button type="submit" className="btn primary">
              {t('expenses.save')}
            </button>
            <button type="button" className="btn" onClick={onDone}>
              {t('common.cancel')}
            </button>
            <span className="sp" />
            {expense &&
              (confirmDelete ? (
                <div className="confirm" role="group" aria-label={t('expenses.deleteConfirm')}>
                  <span>{t('expenses.deleteConfirm')}</span>
                  <button type="button" className="btn danger" onClick={remove} autoFocus>
                    {t('expenses.delete')}
                  </button>
                  <button type="button" className="btn" onClick={() => setConfirmDelete(false)}>
                    {t('common.cancel')}
                  </button>
                </div>
              ) : (
                <button type="button" className="btn ghost danger-text" onClick={() => setConfirmDelete(true)}>
                  {t('expenses.delete')}
                </button>
              ))}
          </div>
        </form>
      </div>
      {expense && <ReceiptCard expense={expense} />}
    </div>
  );
}
