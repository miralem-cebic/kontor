import { Fragment, useId, useMemo, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { SelectField, TextArea, TextField } from '../../components/Field';
import { Icon } from '../../components/Icon';
import { DOCUMENT_LIMITS, draftLineNet, emptyLineDraft, lineDraftFromItem, type DocumentTotals, type GroupDraft, type LineDraft, type LineFieldPath, linePath } from '../../domain/document';
import { DISCOUNT_KINDS, type DiscountDraft, type DiscountKind } from '../../domain/discount';
import type { VatNote } from '../../domain/invoice';
import { byItemName, ITEM_LIMITS, itemMatches } from '../../domain/item';
import { draftBlocks, groupLoose, moveBlock, moveLine, renameGroup, ungroup } from '../../domain/lineGroups';
import { cents, formatCents, formatRate, negate, sum, type Cents } from '../../domain/money';
import { UNITS, type UnitCode } from '../../domain/units';
import { VAT_RATES } from '../../domain/vat';
import type { ItemFile } from '../../data/types';
import { currentLang, t, type MessageKey } from '../../i18n';
import { unitText } from '../../lib/labels';
import { useApp } from '../../store/appStore';

// The lines of a quote or an invoice: taken from the catalogue or typed freely, moved and removed, each with its own
// discount (F23), and in groups with a title and a sum if wanted (F39). The discount of the whole document is set below the lines. The editor works on drafts; the document
// form checks them on "Save".

const DISCOUNT_KIND_KEY: Record<DiscountKind, MessageKey> = {
  none: 'discount.none',
  percent: 'discount.percent',
  amount: 'discount.amount',
};

/** The kind of a discount and its value, as typed; the value is only asked for when there is a discount */
function DiscountFields({ value, onChange, error, className, label }: { value: DiscountDraft; onChange: (patch: Partial<DiscountDraft>) => void; error: string | undefined; className: string; label: string }) {
  return (
    <div className={className}>
      <SelectField<DiscountKind>
        className="l-discount-kind"
        label={label}
        value={value.discountKind}
        options={DISCOUNT_KINDS.map((k) => ({ value: k, label: t(DISCOUNT_KIND_KEY[k]) }))}
        onChange={(discountKind) => onChange({ discountKind, discountValue: discountKind === 'none' ? '' : value.discountValue })}
      />
      {value.discountKind !== 'none' && (
        <TextField className="l-discount-value" label={t('lines.discountValue')} value={value.discountValue} onChange={(discountValue) => onChange({ discountValue })} error={error} inputMode="decimal" maxLength={20} />
      )}
    </div>
  );
}

/** The discount of the whole document, below the lines (F23) */
export function DocumentDiscount({ value, onChange, error }: { value: DiscountDraft; onChange: (patch: Partial<DiscountDraft>) => void; error: string | undefined }) {
  return <DiscountFields value={value} onChange={onChange} error={error} className="doc-discount" label={t('discount.document')} />;
}

let lineSeq = 0;
/** A key for a new line in the editor */
export const newLineKey = (): string => `line-${++lineSeq}`;

/**
 * Renders a change of the lines at once and moves the focus to the first of the elements that can take it. Not in the
 * next frame: what is typed until then would go to the wrong field.
 */
function changeAndFocus(change: () => void, ...selectors: string[]) {
  flushSync(change);
  const targets = selectors.map((s) => document.querySelector<HTMLInputElement | HTMLButtonElement>(s));
  targets.find((el) => el && !el.disabled)?.focus();
}

const lineField = (key: string, field: 'name' | 'quantity') => `[data-line="${key}"] .l-${field} input`;
const groupTitle = (key: string) => `[data-group="${key}"] .l-group input`;
/** The button that moved a line or a group, or the other one when it cannot go further */
const moveButtons = (within: string, by: -1 | 1) => (by < 0 ? ['.l-up', '.l-down'] : ['.l-down', '.l-up']).map((c) => `${within} ${c}`);

interface Props {
  lines: readonly LineDraft[];
  onChange: (lines: LineDraft[]) => void;
  /** The error text of a field, if any */
  errorFor: (path: LineFieldPath | 'lines') => string | undefined;
  /** The document charges no VAT: no rate per line, and the price is not called net */
  withoutVat: boolean;
}

export function LinesEditor({ lines, onChange, errorFor, withoutVat }: Props) {
  const full = lines.length >= DOCUMENT_LIMITS.lines;
  const blocks = draftBlocks(lines);
  const newGroup = (): GroupDraft => ({ key: newLineKey(), title: '' });

  const change = (index: number, patch: Partial<LineDraft>) => onChange(lines.map((l, i) => (i === index ? { ...l, ...patch } : l)));
  /** Adds a line after the lines of its block */
  const add = (line: LineDraft, at: number, focus: 'name' | 'quantity') => {
    changeAndFocus(() => onChange([...lines.slice(0, at), line, ...lines.slice(at)]), lineField(line.key, focus));
  };
  const move = (index: number, by: -1 | 1) => {
    changeAndFocus(() => onChange(moveLine(lines, index, by)), ...moveButtons(`[data-line="${lines[index]?.key ?? ''}"]`, by));
  };
  const moveGroup = (block: number, key: string, by: -1 | 1) => {
    changeAndFocus(() => onChange(moveBlock(lines, block, by)), ...moveButtons(`[data-group="${key}"] .line-group-head`, by));
  };
  const addGroup = () => {
    const group = newGroup();
    changeAndFocus(() => onChange([...lines, emptyLineDraft(newLineKey(), group)]), groupTitle(group.key));
  };
  const makeGroup = (block: number) => {
    const group = newGroup();
    changeAndFocus(() => onChange(groupLoose(lines, block, group)), groupTitle(group.key));
  };

  const addGroupButton = (
    <button type="button" className="btn" onClick={addGroup} disabled={full}>
      <Icon n="plus" s={14} />
      {t('lines.addGroup')}
    </button>
  );
  const lastIsGroup = blocks.at(-1)?.group != null;

  return (
    <div className="lines">
      {lines.length === 0 && (
        <>
          <p className="empty">{t('lines.empty')}</p>
          <AddLines group={null} full={full} onAdd={(line, focus) => add(line, 0, focus)}>
            {addGroupButton}
          </AddLines>
        </>
      )}
      {blocks.map((block, b) => {
        const first = block.lines[0];
        if (!first) return null;
        const { group } = first.line;
        const end = first.index + block.lines.length;
        const fields = block.lines.map(({ line, index, pos }) => (
          <LineFields
            key={line.key}
            line={line}
            index={index}
            pos={pos}
            last={index === lines.length - 1}
            withoutVat={withoutVat}
            errorFor={errorFor}
            onChange={(patch) => change(index, patch)}
            onMove={(by) => move(index, by)}
            onRemove={() => onChange(lines.filter((_, i) => i !== index))}
          />
        ));
        const adding = (
          <AddLines group={group} full={full} onAdd={(line, focus) => add(line, end, focus)}>
            {!group && (
              <button type="button" className="btn" onClick={() => makeGroup(b)}>
                {t('lines.makeGroup')}
              </button>
            )}
            {!group && b === blocks.length - 1 && addGroupButton}
          </AddLines>
        );
        // a block without a group has no key of its own; its place is enough, and its lines keep theirs
        if (!group) {
          return (
            <Fragment key={`loose-${b}`}>
              {fields}
              {adding}
            </Fragment>
          );
        }
        return (
          <GroupFields
            key={group.key}
            group={group}
            pos={block.pos}
            total={sum(block.lines.map((l) => draftLineNet(l.line, currentLang()) ?? cents(0)))}
            error={errorFor(linePath(first.index, 'group'))}
            first={b === 0}
            last={b === blocks.length - 1}
            onRename={(title) => onChange(renameGroup(lines, group.key, title))}
            onMove={(by) => moveGroup(b, group.key, by)}
            onUngroup={() => onChange(ungroup(lines, group.key))}
          >
            {fields}
            {adding}
          </GroupFields>
        );
      })}
      {lastIsGroup && <div className="card-actions">{addGroupButton}</div>}
      {errorFor('lines') && (
        <p className="f-error" role="alert">
          {errorFor('lines')}
        </p>
      )}
      {full && <p className="f-hint">{t('lines.limit', { max: DOCUMENT_LIMITS.lines })}</p>}
    </div>
  );
}

/** The buttons that add a line to a group or to the lines without one, and the catalogue while it is open */
function AddLines({ group, full, onAdd, children }: { group: GroupDraft | null; full: boolean; onAdd: (line: LineDraft, focus: 'name' | 'quantity') => void; children?: ReactNode }) {
  const [picking, setPicking] = useState(false);
  if (picking) {
    return (
      <CataloguePicker
        onPick={(item) => {
          setPicking(false);
          onAdd(lineDraftFromItem(newLineKey(), item, currentLang(), group), 'quantity');
        }}
        onClose={() => setPicking(false)}
      />
    );
  }
  return (
    <div className="card-actions">
      <button type="button" className="btn" onClick={() => setPicking(true)} disabled={full}>
        <Icon n="item" s={14} />
        {t('lines.addFromCatalogue')}
      </button>
      <button type="button" className="btn" onClick={() => onAdd(emptyLineDraft(newLineKey(), group), 'name')} disabled={full}>
        <Icon n="plus" s={14} />
        {t('lines.addFree')}
      </button>
      {children}
    </div>
  );
}

interface GroupProps {
  group: GroupDraft;
  pos: string;
  /** The lines that can be read already, after their discounts */
  total: Cents;
  error: string | undefined;
  first: boolean;
  last: boolean;
  onRename: (title: string) => void;
  onMove: (by: -1 | 1) => void;
  onUngroup: () => void;
  children: ReactNode;
}

/** A group of lines (F39): its title, its lines and its sum */
function GroupFields({ group, pos, total, error, first, last, onRename, onMove, onUngroup, children }: GroupProps) {
  const legendId = useId();
  return (
    <fieldset className="line-group" data-group={group.key} aria-labelledby={legendId}>
      <legend id={legendId} className="visually-hidden">
        {t('lines.group', { pos })}
      </legend>
      <div className="line-group-head">
        <span className="line-no" aria-hidden="true">
          {pos}
        </span>
        <TextField className="l-group" label={t('lines.groupTitle')} value={group.title} onChange={onRename} error={error} required maxLength={DOCUMENT_LIMITS.groupTitle} />
        <div className="l-actions">
          <button type="button" className="icon-btn l-up" onClick={() => onMove(-1)} disabled={first} aria-label={t('lines.groupUp', { pos })}>
            <Icon n="chevU" s={14} />
          </button>
          <button type="button" className="icon-btn l-down" onClick={() => onMove(1)} disabled={last} aria-label={t('lines.groupDown', { pos })}>
            <Icon n="chevD" s={14} />
          </button>
          <button type="button" className="icon-btn" onClick={onUngroup} aria-label={t('lines.ungroup', { pos })} title={t('lines.ungroup', { pos })}>
            <Icon n="x" s={14} />
          </button>
        </div>
      </div>
      {children}
      <p className="line-group-total">
        <span>{t('lines.groupTotal', { title: group.title.trim() || pos })}</span>
        <span className="num">{formatCents(total, currentLang())}</span>
      </p>
    </fieldset>
  );
}

interface LineProps {
  line: LineDraft;
  index: number;
  /** The number of the line as the document shows it */
  pos: string;
  last: boolean;
  withoutVat: boolean;
  errorFor: Props['errorFor'];
  onChange: (patch: Partial<LineDraft>) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}

function LineFields({ line, index, pos: n, last, withoutVat, errorFor, onChange, onMove, onRemove }: LineProps) {
  const lang = currentLang();
  const e = (field: Parameters<typeof linePath>[1]) => errorFor(linePath(index, field));
  const net = draftLineNet(line, lang);
  const legendId = useId();
  const totalId = useId();
  return (
    <fieldset className="line" data-line={line.key} aria-labelledby={legendId}>
      <legend id={legendId} className="visually-hidden">
        {t('lines.line', { n })}
      </legend>
      <div className="line-main">
        <span className="line-no" aria-hidden="true">
          {n}
        </span>
        <TextField className="l-name" label={t('lines.name')} value={line.name} onChange={(name) => onChange({ name })} error={e('name')} required maxLength={ITEM_LIMITS.name} />
        <TextField className="l-quantity" label={t('lines.quantity')} value={line.quantity} onChange={(quantity) => onChange({ quantity })} error={e('quantity')} required inputMode="decimal" maxLength={15} />
        <SelectField<UnitCode> className="l-unit" label={t('lines.unit')} value={line.unit} options={UNITS.map((u) => ({ value: u, label: unitText(u) }))} onChange={(unit) => onChange({ unit })} />
        <TextField
          className="l-price"
          label={withoutVat ? t('lines.unitPrice') : t('lines.unitPriceNet')}
          value={line.unitPrice}
          onChange={(unitPrice) => onChange({ unitPrice })}
          error={e('unitPrice')}
          required
          inputMode="decimal"
          maxLength={20}
        />
        {!withoutVat && (
          <SelectField
            className="l-rate"
            label={t('lines.vatRate')}
            value={String(line.vatRate)}
            options={VAT_RATES.map((r) => ({ value: String(r), label: formatRate(r, lang) }))}
            onChange={(v) => {
              const vatRate = VAT_RATES.find((r) => String(r) === v);
              if (vatRate !== undefined) onChange({ vatRate });
            }}
          />
        )}
        <div className="field l-total">
          <span className="f-label" id={totalId}>
            {t('lines.total')}
          </span>
          <output aria-labelledby={totalId}>{net === null ? '–' : formatCents(net, lang)}</output>
        </div>
      </div>
      <div className="line-sub">
        <TextArea className="l-description" label={t('lines.description')} value={line.description} onChange={(description) => onChange({ description })} error={e('description')} maxLength={ITEM_LIMITS.description} rows={2} />
        <DiscountFields value={line} onChange={onChange} error={e('discountValue')} className="l-discount" label={t('lines.discount')} />
        <div className="l-actions">
          <button type="button" className="icon-btn l-up" onClick={() => onMove(-1)} disabled={index === 0} aria-label={t('lines.moveUp', { n })}>
            <Icon n="chevU" s={14} />
          </button>
          <button type="button" className="icon-btn l-down" onClick={() => onMove(1)} disabled={last} aria-label={t('lines.moveDown', { n })}>
            <Icon n="chevD" s={14} />
          </button>
          <button type="button" className="icon-btn" onClick={onRemove} aria-label={t('lines.remove', { n })}>
            <Icon n="x" s={14} />
          </button>
        </div>
      </div>
    </fieldset>
  );
}

/** Search the catalogue and take an item over as a new line */
function CataloguePicker({ onPick, onClose }: { onPick: (item: ItemFile) => void; onClose: () => void }) {
  const all = useApp((s) => s.items);
  const [query, setQuery] = useState('');
  const lang = currentLang();
  const searchId = useId();
  const active = useMemo(() => [...all.values()].filter((i) => !i.deletedAt).sort(byItemName), [all]);
  const shown = active.filter((i) => itemMatches(i, query));
  return (
    <section className="picker" aria-label={t('lines.catalogue')}>
      {active.length === 0 ? (
        <p className="empty">{t('lines.catalogueEmpty')}</p>
      ) : (
        <>
          <label className="visually-hidden" htmlFor={searchId}>
            {t('lines.catalogueSearch')}
          </label>
          <input id={searchId} className="search-in" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('lines.catalogueSearch')} autoFocus />
          {shown.length === 0 ? (
            <p className="empty" role="status">
              {t('lines.catalogueNoMatch')}
            </p>
          ) : (
            <ul className="picker-list">
              {shown.map((item) => (
                <li key={item.id}>
                  <button type="button" className="row-link" onClick={() => onPick(item)}>
                    <span>
                      {item.name}
                      <small>
                        {[item.number, t('lines.perUnit', { price: formatCents(item.netPrice, lang), unit: unitText(item.unit) })].filter(Boolean).join(' · ')}
                      </small>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <div className="card-actions">
        <button type="button" className="btn" onClick={onClose}>
          {t('lines.catalogueClose')}
        </button>
      </div>
    </section>
  );
}

const NOTE_KEY: Record<VatNote, MessageKey> = {
  smallBusiness: 'totals.smallBusiness',
  reverseCharge: 'totals.reverseCharge',
  intraCommunitySupply: 'totals.intraCommunitySupply',
  notTaxable: 'totals.notTaxable',
};

/**
 * Net, VAT per rate and gross. Discounts (F23) show as the lines before them and what they took off. A document without
 * VAT shows only the total and the note that says why.
 */
export function Totals({ totals, note }: { totals: DocumentTotals; note: VatNote | null }) {
  const lang = currentLang();
  return (
    <div className="totals-box">
      <dl className="totals" aria-label={t('totals.label')}>
        {totals.discount !== 0 && (
          <>
            <dt>{t('totals.subtotal')}</dt>
            <dd>{formatCents(totals.subtotal, lang)}</dd>
            <dt>{t('totals.discount')}</dt>
            <dd>{formatCents(negate(totals.discount), lang)}</dd>
          </>
        )}
        {!note && (
          <>
            <dt>{t('totals.net')}</dt>
            <dd>{formatCents(totals.net, lang)}</dd>
            {totals.byRate.map((r) => (
              <Pair key={r.rate} label={t('totals.vat', { rate: formatRate(r.rate, lang) })} value={formatCents(r.tax, lang)} />
            ))}
          </>
        )}
        <dt className="grand">{t('totals.gross')}</dt>
        <dd className="grand">{formatCents(totals.gross, lang)}</dd>
      </dl>
      {note && <p className="f-hint">{t(NOTE_KEY[note])}</p>}
    </div>
  );
}

const Pair = ({ label, value }: { label: string; value: string }) => (
  <>
    <dt>{label}</dt>
    <dd>{value}</dd>
  </>
);
