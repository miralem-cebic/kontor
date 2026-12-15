// Build acceptance test: open dist/index.html via file:// in the installed Chrome
// and check that the app starts without console errors.
import { chromium } from 'playwright-core';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { readdirSync, statSync } from 'node:fs';

// Size budget (#98): the script is parsed on every start, from disk and without a cache, so it must not grow silently,
// for example when a full font is embedded again instead of the subset. dist/assets holds exactly these two files:
// the fonts are inlined, and a font file next to them would be one the page never loads.
const BUDGET = { 'app.js': 2 * 1024 * 1024, 'style.css': 128 * 1024 };
const budgetProblems = [];
const assets = readdirSync(resolve('dist/assets'));
for (const name of assets) {
  const size = statSync(resolve('dist/assets', name)).size;
  const limit = BUDGET[name];
  console.log(`dist/assets/${name}: ${size} bytes${limit ? ` (budget ${limit})` : ''}`);
  if (limit === undefined) budgetProblems.push(`unexpected file dist/assets/${name}`);
  else if (size > limit) budgetProblems.push(`dist/assets/${name} is ${size} bytes, more than its budget of ${limit}`);
}
for (const name of Object.keys(BUDGET)) if (!assets.includes(name)) budgetProblems.push(`dist/assets/${name} is missing`);

const url = pathToFileURL(resolve('dist/index.html')).href;
const channel = process.env.BROWSER_CHANNEL || 'chrome';
const browser = await chromium.launch({ channel, headless: process.env.HEADED ? false : true });
const page = await browser.newPage();
const problems = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(`${m.type()}: ${m.text()}`); });
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
page.on('requestfailed', (r) => problems.push(`requestfailed: ${r.url()} ${r.failure()?.errorText}`));

await page.goto(url);
// The first screen of the setup assistant: the browser check with its "continue" button
await page.locator('.wizard button.primary').first().waitFor({ timeout: 5000 });
const env = await page.evaluate(async () => {
  await document.fonts.ready;
  return {
    protocol: location.protocol,
    secureContext: isSecureContext,
    directoryPicker: typeof showDirectoryPicker === 'function',
    indexedDb: typeof indexedDB !== 'undefined',
    subtleCrypto: typeof crypto.subtle?.digest === 'function',
    font: document.fonts.check('600 14px "Inter"'),
    fontFamilyUsed: getComputedStyle(document.body).fontFamily.split(',')[0],
    ui: document.querySelector('.wizard button.primary')?.textContent ?? null,
  };
});
console.log(`Browser: ${channel} ${browser.version()}`);
console.log(env);
console.log(problems.length ? `PROBLEMS:\n${problems.join('\n')}` : 'No console errors or warnings.');
console.log(budgetProblems.length ? `SIZE BUDGET:\n${budgetProblems.join('\n')}` : 'Within the size budget.');
await browser.close();
process.exit(problems.length || budgetProblems.length || !env.directoryPicker || !env.secureContext || !env.subtleCrypto || !env.font ? 1 : 0);
