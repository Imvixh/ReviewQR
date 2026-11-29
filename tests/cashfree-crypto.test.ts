import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { rupeesToPaise, verifyCashfreeWebhookSignature } from '../src/lib/payments/cashfree-crypto';

describe('Cashfree signature and money helpers', () => {
  it('verifies Cashfree HMAC over timestamp followed by the exact raw body', () => {
    const timestamp = '1785401067911';
    const rawBody = '{"data":{"payment_amount":99.00}}';
    const signature = createHmac('sha256', 'sandbox-secret').update(timestamp + rawBody).digest('base64');

    expect(verifyCashfreeWebhookSignature(signature, timestamp, rawBody, 'sandbox-secret')).toBe(true);
    expect(verifyCashfreeWebhookSignature(signature, timestamp, `${rawBody} `, 'sandbox-secret')).toBe(false);
    expect(verifyCashfreeWebhookSignature(signature, null, rawBody, 'sandbox-secret')).toBe(false);
  });

  it('converts only valid rupee amounts to integer paise', () => {
    expect(rupeesToPaise(99)).toBe(9900);
    expect(rupeesToPaise(999.99)).toBe(99999);
    expect(rupeesToPaise(1.001)).toBeNull();
    expect(rupeesToPaise('99')).toBeNull();
  });
});
