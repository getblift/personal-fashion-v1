// Tests the shopping links end to end against a running API:
//   1. asks the API for a tracked link (POST /v1/clicks), like the app's Buy button,
//   2. opens /go/<id> without following it and prints where it sends the shopper,
//   3. checks our IDs are in that link,
//   4. optionally sends a fake sale and a return for it (needs the postback token).
//
// Usage:  npx tsx scripts/test-affiliate.mts [API_URL] [POSTBACK_TOKEN]
// e.g.    npx tsx scripts/test-affiliate.mts http://localhost:8080 test-token
// The test links are store search pages, so they always exist and are safe to open on a phone.

const api = (process.argv[2] ?? 'http://localhost:8080').replace(/\/$/, '');
const token = process.argv[3] ?? '';

const LINKS = [
  { store: 'Amazon', url: 'https://www.amazon.in/s?k=lavender+formal+shirt+men', expect: (u: URL) => u.searchParams.get('tag') },
  { store: 'Flipkart', url: 'https://www.flipkart.com/search?q=lavender+formal+shirt+men', expect: (u: URL) => u.host === 'dl.flipkart.com' ? u.searchParams.get('affid') : null },
  { store: 'Ajio', url: 'https://www.ajio.com/search/?text=lavender%20shirt', expect: (u: URL) => (u.host.endsWith('ajio.com') ? null : u.host) },
  { store: 'Myntra (should be refused)', url: 'https://www.myntra.com/shirts', expect: () => null },
];

let failures = 0;
let flipkartClick = '';
for (const l of LINKS) {
  const r = await fetch(`${api}/v1/clicks`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: l.url, source: 'buy' }) });
  const b = (await r.json()) as { clickId?: string; go?: string; tracked?: boolean; error?: string; code?: string };
  console.log(`\n${l.store}`);
  if (l.store.startsWith('Myntra')) {
    const ok = r.status === 422 && b.code === 'unsupported_myntra';
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  refused: ${r.status} ${b.error ?? ''}`);
    if (!ok) failures++;
    continue;
  }
  if (!r.ok || !b.go) { console.log(`  FAIL  ${r.status} ${b.error ?? ''}`); failures++; continue; }
  const go = await fetch(b.go, { redirect: 'manual' });
  const to = go.headers.get('location') ?? '';
  const id = to ? l.expect(new URL(to)) : null;
  console.log(`  tap link:  ${b.go}`);
  console.log(`  sends to:  ${to}`);
  console.log(`  ${b.tracked ? (id ? 'PASS' : 'FAIL') : 'NOTE'}  ${b.tracked ? `tracked with ${id}` : 'untracked: this store has no affiliate ID set yet (placeholder)'}`);
  if (b.tracked && !id) failures++;
  if (l.store === 'Flipkart') flipkartClick = b.clickId ?? '';
}

if (token && flipkartClick) {
  console.log('\nSale report (postback) for the Flipkart click');
  const q = (status: string) => `${api}/v1/affiliate/postback?token=${encodeURIComponent(token)}&network=test&order_id=TEST-${flipkartClick.slice(0, 8)}&status=${status}&subid=${flipkartClick}&sale=1299&commission=64.95`;
  for (const status of ['pending', 'returned']) {
    const r = await fetch(q(status));
    const b = (await r.json()) as { ok?: boolean; matched?: boolean };
    const ok = r.ok && b.matched === true;
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${status}: ${r.status} ${JSON.stringify(b)}`);
    if (!ok) failures++;
  }
  const bad = await fetch(`${api}/v1/affiliate/postback?token=wrong&network=test&order_id=X&status=pending`);
  console.log(`  ${bad.status === 403 ? 'PASS' : 'FAIL'}  wrong token refused: ${bad.status}`);
  if (bad.status !== 403) failures++;
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
