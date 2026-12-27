import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeXRechnung } from '../../src/app/eInvoice';
import { E_INVOICE_CASES, issuedInvoice, type IssuedInvoice } from '../fixtures/einvoice/cases';

// The XML of every case against the official validator of KoSIT with the XRechnung rules: the schema, EN 16931 and the
// German rules (ADR 0005). scripts/fetch-kosit.mjs gets the validator; run with `npm run test:einvoice`.

const cache = fileURLToPath(new URL('../../node_modules/.cache/kosit/', import.meta.url));
const kosit = join(cache, readFileSync(join(cache, 'current'), 'utf8').trim());

interface Verdict {
  accepted: boolean;
  /** The rules the validator matched to the file */
  scenario: string;
  /** Every finding, warnings and notes included: "level code" */
  findings: string[];
}

const xmlOf = (inv: IssuedInvoice): string => {
  const r = makeXRechnung(inv, inv.issued);
  if (!r.ok) throw new Error(r.error.join(', '));
  return new TextDecoder().decode(r.value);
};

const sample = xmlOf(issuedInvoice());
/** The sample with one change; fails when there is nothing to change, so that a control never passes by accident */
const broken = (from: string | RegExp, to: string): string => {
  const xml = sample.replace(from, to);
  if (xml === sample) throw new Error(`Nothing to replace: ${String(from)}`);
  return xml;
};

/** Files the validator has to refuse. Without them, a validator that accepts everything would look like a success. */
const CONTROLS = [
  { name: 'control-wrong-total', xml: broken('<ram:GrandTotalAmount>1585.38', '<ram:GrandTotalAmount>1585.39'), rule: 'BR-CO-15' },
  { name: 'control-no-buyer-reference', xml: broken(/<ram:BuyerReference>.*?<\/ram:BuyerReference>/, ''), rule: 'BR-DE-15' },
];

let dir = '';
const verdicts = new Map<string, Verdict>();

const attribute = (tag: string, name: string): string => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1] ?? '';

function readVerdict(name: string): Verdict {
  const file = join(dir, 'reports', `${name}-report.xml`);
  if (!existsSync(file)) throw new Error(`The validator wrote no report for ${name}`);
  const report = readFileSync(file, 'utf8');
  return {
    accepted: report.includes('<rep:accept>') && !report.includes('<rep:reject>'),
    scenario: /<s:name>([^<]*)</.exec(report)?.[1] ?? '',
    findings: [...report.matchAll(/<rep:message\b[^>]*>/g)].map(([tag]) => `${attribute(tag, 'level')} ${attribute(tag, 'code')}`),
  };
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'kontor-einvoice-'));
  mkdirSync(join(dir, 'reports'));
  const files = [...E_INVOICE_CASES.map((c) => ({ name: c.name, xml: xmlOf(c.invoice()) })), ...CONTROLS];
  for (const f of files) writeFileSync(join(dir, `${f.name}.xml`), f.xml);
  const configuration = join(kosit, 'configuration');
  const args = ['-jar', join(kosit, 'validator.jar'), '-s', join(configuration, 'scenarios.xml'), '-r', configuration, '-o', join(dir, 'reports'), ...files.map((f) => join(dir, `${f.name}.xml`))];
  try {
    execFileSync('java', args, { stdio: 'pipe' });
  } catch (e) {
    // the exit code is the number of refused files, and the controls are refused: the reports tell what happened
    if (!(e instanceof Error) || !('status' in e) || typeof e.status !== 'number') throw e;
  }
  for (const f of files) verdicts.set(f.name, readVerdict(f.name));
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('the XRechnung validator of KoSIT', () => {
  it.each(E_INVOICE_CASES.map((c) => c.name))('accepts %s without a finding', (name) =>
    expect(verdicts.get(name)).toEqual({ accepted: true, scenario: 'EN16931 XRechnung (CII)', findings: [] }),
  );

  it.each(CONTROLS)('refuses $name', ({ name, rule }) => {
    const verdict = verdicts.get(name);
    expect(verdict?.accepted).toBe(false);
    expect(verdict?.findings).toContain(`error ${rule}`);
  });
});
