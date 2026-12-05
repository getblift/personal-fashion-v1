// Builds the unpacked extension into dist/ and writes manifest.json.
// Settings come from environment variables so the same code serves dev and beta:
//   API_URL           e.g. https://stylist-dev-api.<...>.azurecontainerapps.io
//   GOOGLE_CLIENT_ID  OAuth client of type "Chrome Extension" for this extension's ID
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const here = new URL('.', import.meta.url).pathname;
const out = `${here}dist`;
const apiUrl = (process.env.API_URL ?? 'https://stylist-dev-api.bravedesert-72f1d4aa.eastus2.azurecontainerapps.io').replace(/\/$/, '');
const clientId = process.env.GOOGLE_CLIENT_ID ?? '443534643414-s7f6fu4aggijs8365k9eu0d15n6c9uce.apps.googleusercontent.com';

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

await build({
  entryPoints: { background: `${here}src/background.ts`, content: `${here}src/content.ts`, sidepanel: `${here}src/sidepanel.ts` },
  bundle: true, outdir: out, format: 'iife', target: 'chrome120', minify: false,
  define: { __API_URL__: JSON.stringify(apiUrl) },
});
cpSync(`${here}static/sidepanel.html`, `${out}/sidepanel.html`);
for (const size of [16, 32, 48, 128]) cpSync(`${here}static/icon${size}.png`, `${out}/icon${size}.png`);

const shops = ['https://www.amazon.in/*', 'https://www.amazon.com/*', 'https://www.myntra.com/*', 'https://www.flipkart.com/*', 'https://www.ajio.com/*'];
const imageHosts = ['https://m.media-amazon.com/*', 'https://images-na.ssl-images-amazon.com/*', 'https://assets.myntassets.com/*',
  'https://*.flixcart.com/*', 'https://assets.ajio.com/*'];
const manifest = {
  manifest_version: 3,
  name: 'Blift – clip it, style it, try it on',
  short_name: 'Blift',
  version: JSON.parse(readFileSync(`${here}package.json`, 'utf8')).version,
  description: 'Clip the clothes you\'re torn on while shopping, then see them styled as an outfit, on you.',
  // Public key: fixes the extension ID (hpclhbchhihihiamgekdojdhpknhggna) for Google sign-in and storage CORS.
  key: readFileSync(`${here}static/public-key.txt`, 'utf8').trim(),
  icons: { 16: 'icon16.png', 32: 'icon32.png', 48: 'icon48.png', 128: 'icon128.png' },
  action: { default_title: 'Open Blift', default_icon: { 16: 'icon16.png', 32: 'icon32.png' } },
  side_panel: { default_path: 'sidepanel.html' },
  background: { service_worker: 'background.js' },
  permissions: ['identity', 'storage', 'sidePanel'],
  host_permissions: [...shops, ...imageHosts, `${apiUrl}/*`],
  content_scripts: [{ matches: shops, js: ['content.js'], run_at: 'document_idle' }],
  oauth2: { client_id: clientId, scopes: ['openid', 'email', 'profile'] },
};
writeFileSync(`${out}/manifest.json`, JSON.stringify(manifest, null, 2));
console.log(`built ${out} (API ${apiUrl}, Google client ${clientId.startsWith('SET_') ? 'NOT SET' : 'set'})`);
