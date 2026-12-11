import fs from 'node:fs';
import path from 'node:path';

const source = fs.readFileSync('src/config/billingReleasePolicy.ts', 'utf8');
const link = source.match(/WEB_SUPPORT_DEVELOPER_URL = '(https:\/\/buy\.stripe\.com\/[A-Za-z0-9]+)'/)?.[1];
if (!link) throw new Error('Missing canonical Stripe support link.');
const dir = path.join('dist', 'assets');
const bundle = fs.readdirSync(dir).filter(name => name.endsWith('.js')).map(name => fs.readFileSync(path.join(dir, name), 'utf8')).join('\n');
if (!bundle.includes(link) || !bundle.includes('Choose monthly') || !bundle.includes('Choose annual') || !bundle.includes('Support Inkbound')) {
  throw new Error('Hosting blocked: public Inkbound billing/support controls missing from production bundle.');
}
if (bundle.includes('Owner-only Stripe Sandbox test mode is active. No real payment will be charged.')) {
  throw new Error('Hosting blocked: misleading live billing test banner present.');
}
console.log('PASS: production Hosting bundle retains subscription controls and canonical support link.');
