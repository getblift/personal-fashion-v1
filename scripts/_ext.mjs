import { chromium } from 'playwright';
const code = process.env.CODE;
const ctx = await chromium.launchPersistentContext('/tmp/extprof-' + Date.now(), {
  headless: true, channel: 'chromium',
  args: ['--disable-extensions-except=/home/claude/getblift/blift_chrome_extension', '--load-extension=/home/claude/getblift/blift_chrome_extension'],
});
let sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker', { timeout: 15000 });
const id = new URL(sw.url()).host;
console.log('extension id', id);
const p = await ctx.newPage();
const logs = [];
p.on('console', m => logs.push(`${m.type()}: ${m.text()}`));
p.on('pageerror', e => logs.push('pageerror: ' + e));
p.on('response', r => { if (r.url().includes('azurecontainerapps')) logs.push(`net ${r.status()} ${r.url()}`); });
p.on('requestfailed', r => logs.push(`netfail ${r.url()} ${r.failure()?.errorText}`));
await p.goto(`chrome-extension://${id}/sidepanel.html`);
await p.click('#showCode');
await p.fill('#code', code);
await p.click('#useCode');
await p.waitForTimeout(6000);
console.log('signinStatus:', await p.textContent('#signinStatus'));
console.log('app visible:', await p.isVisible('#app'), 'who:', await p.textContent('#who'));
console.log(logs.join('\n'));
await ctx.close();
