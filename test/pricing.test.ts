import { describe, expect, it } from 'vitest';
import { priceUsage, validateChargeProperties } from '../src/services/pricing.js';
import { addInterval, fcfa } from '../src/util.js';

describe('tarification à l’usage', () => {
  it('standard avec unités offertes', () => {
    expect(priceUsage('standard', { unit_amount: 25, free_units: 100 }, 150)).toBe(1250);
    expect(priceUsage('standard', { unit_amount: 25, free_units: 100 }, 80)).toBe(0);
  });

  it('par paquet (arrondi au paquet supérieur)', () => {
    expect(priceUsage('package', { amount: 5000, package_size: 1000 }, 1)).toBe(5000);
    expect(priceUsage('package', { amount: 5000, package_size: 1000 }, 1000)).toBe(5000);
    expect(priceUsage('package', { amount: 5000, package_size: 1000 }, 1001)).toBe(10000);
    expect(priceUsage('package', { amount: 5000, package_size: 1000 }, 0)).toBe(0);
  });

  it('par tranches progressives', () => {
    const props = validateChargeProperties('graduated', {
      ranges: [
        { from: 0, to: 100, per_unit: 0, flat: 0 },
        { from: 100, to: 1000, per_unit: 20, flat: 500 },
        { from: 1000, to: null, per_unit: 10, flat: 0 },
      ],
    });
    expect(priceUsage('graduated', props, 50)).toBe(0);
    expect(priceUsage('graduated', props, 150)).toBe(50 * 20 + 500);
    expect(priceUsage('graduated', props, 1500)).toBe(900 * 20 + 500 + 500 * 10);
  });

  it('refuse des tranches non contiguës', () => {
    expect(() =>
      validateChargeProperties('graduated', { ranges: [{ from: 0, to: 10 }, { from: 20, to: null }] }),
    ).toThrow(/contiguës/);
  });
});

describe('utilitaires', () => {
  it('formate les FCFA', () => {
    expect(fcfa(1250000)).toBe('1 250 000 FCFA');
  });
  it('gère les fins de mois', () => {
    expect(addInterval(new Date('2026-01-31T00:00:00Z'), 'monthly').toISOString()).toBe('2026-02-28T00:00:00.000Z');
    expect(addInterval(new Date('2026-11-28T10:00:00Z'), 'yearly').toISOString()).toBe('2027-11-28T10:00:00.000Z');
  });
});
