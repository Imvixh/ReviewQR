import { createHmac, timingSafeEqual } from 'node:crypto';

export function verifyCashfreeWebhookSignature(
  signature: string | null,
  timestamp: string | null,
  rawBody: string,
  clientSecret: string
): boolean {
  if (!signature || !timestamp || signature.length > 256 || timestamp.length > 32) return false;
  const expected = createHmac('sha256', clientSecret).update(timestamp + rawBody).digest();
  const received = Buffer.from(signature, 'base64');
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export function rupeesToPaise(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  const paise = Math.round(value * 100);
  return Math.abs(value * 100 - paise) < 0.00001 ? paise : null;
}
