// Gets the official XRechnung bundle of KoSIT (validator and rules) for `npm run test:einvoice`: downloads it once into
// node_modules/.cache/kosit, checks its SHA-256 and unpacks the validator and its configuration. Needs `unzip`; the
// validator itself needs Java 11 or newer. For a new XRechnung release, change VERSION, URL and SHA256 together:
// https://xeinkauf.de/xrechnung/versionen-und-bundles/
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '2026-08-31';
const URL_BUNDLE = `https://projekte.kosit.org/api/v4/projects/356/packages/maven/de/xeinkauf/xrechnung-3.0.2-bundle/${VERSION}/xrechnung-3.0.2-bundle-${VERSION}.zip`;
const SHA256 = '5f5426741a03e0b9abc7de83acd97309c09498241d132fc035f9c830be7203de';
const ATTEMPTS = 3;

const cache = fileURLToPath(new URL('../node_modules/.cache/kosit/', import.meta.url));
const target = join(cache, VERSION);

async function download() {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(URL_BUNDLE, { signal: AbortSignal.timeout(120_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    } catch (e) {
      if (attempt === ATTEMPTS) throw new Error(`Could not download ${URL_BUNDLE}`, { cause: e });
      console.warn(`Attempt ${attempt} of ${ATTEMPTS} failed (${e}), trying again`);
      await new Promise((resolve) => setTimeout(resolve, attempt * 5_000));
    }
  }
}

if (existsSync(target)) {
  console.log(`KoSIT bundle ${VERSION} is there`);
} else {
  const bytes = await download();
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== SHA256) throw new Error(`The bundle has the SHA-256 ${actual}, expected ${SHA256}`);

  // unpacked beside the target and renamed at the end, so that an interrupted run leaves nothing that looks complete
  const partial = `${target}.partial`;
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial, { recursive: true });
  const bundle = join(partial, 'bundle.zip');
  writeFileSync(bundle, bytes);
  execFileSync('unzip', ['-q', '-j', bundle, 'validator-*-standalone.jar', '*-validator-configuration-*.zip', '-d', partial]);
  const only = (pattern) => {
    const found = readdirSync(partial).filter((f) => pattern.test(f));
    if (found.length !== 1) throw new Error(`Expected one file like ${pattern} in the bundle, found ${found.length}`);
    return join(partial, found[0]);
  };
  renameSync(only(/^validator-.*-standalone\.jar$/), join(partial, 'validator.jar'));
  const configuration = only(/-validator-configuration-.*\.zip$/);
  execFileSync('unzip', ['-q', configuration, '-d', join(partial, 'configuration')]);
  rmSync(configuration);
  rmSync(bundle);
  renameSync(partial, target);
  console.log(`KoSIT bundle ${VERSION} downloaded and checked`);
}
writeFileSync(join(cache, 'current'), VERSION);
