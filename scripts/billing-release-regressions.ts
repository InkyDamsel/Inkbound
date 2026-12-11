import assert from 'node:assert/strict';
import { webBillingIsOpen, WEB_SUPPORT_DEVELOPER_URL } from '../src/config/billingReleasePolicy';
for (const flag of [undefined, 'false', 'true', 'invalid']) {
  assert.equal(webBillingIsOpen(true, false, flag), true, 'production web must retain checkout');
  assert.equal(webBillingIsOpen(true, true, flag), false, 'native production stays closed');
  assert.equal(webBillingIsOpen(false, true, flag), false, 'native dev stays closed');
}
assert.equal(webBillingIsOpen(false, false, undefined), false);
assert.equal(webBillingIsOpen(false, false, 'false'), false);
assert.equal(webBillingIsOpen(false, false, 'true'), true);
assert.equal(new URL(WEB_SUPPORT_DEVELOPER_URL).origin, 'https://buy.stripe.com');
assert.equal(WEB_SUPPORT_DEVELOPER_URL, 'https://buy.stripe.com/8x28wI5K22g30ohgtYa7C00');
console.log('PASS: web billing persistence, native isolation, dev opt-in, canonical support URL');
