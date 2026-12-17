import { describe, expect, it } from 'vitest';
import { normalizeColombianMobile, tryNormalizeColombianMobile } from '../../src/lib/phone.js';

describe('normalizeColombianMobile', () => {
  it.each([
    ['3001234567', '573001234567'],
    ['+57 300 123 4567', '573001234567'],
    ['573001234567', '573001234567'],
    ['0057-300-123-4567', '573001234567'],
    ['(300) 123.4567', '573001234567'],
  ])('%s -> %s', (input, expected) => {
    expect(normalizeColombianMobile(input)).toBe(expected);
  });

  it.each(['6011234567', '30012345', '+1 300 123 4567', 'abc', '57300123456'])('rechaza %s', (input) => {
    expect(tryNormalizeColombianMobile(input)).toBeNull();
  });
});
