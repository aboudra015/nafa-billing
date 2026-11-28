import { z } from 'zod';

/** Modèles de tarification à l'usage (inspirés de Lago). Montants en XOF entiers. */

export const standardProps = z.object({
  unit_amount: z.number().nonnegative(),
  free_units: z.number().nonnegative().default(0),
});

export const packageProps = z.object({
  amount: z.number().nonnegative(), // prix d'un paquet
  package_size: z.number().positive(),
  free_units: z.number().nonnegative().default(0),
});

export const graduatedProps = z.object({
  ranges: z
    .array(
      z.object({
        from: z.number().nonnegative(),
        to: z.number().positive().nullable(), // null = illimité
        per_unit: z.number().nonnegative().default(0),
        flat: z.number().nonnegative().default(0),
      }),
    )
    .min(1),
});

export type ChargeModel = 'standard' | 'package' | 'graduated';

export function validateChargeProperties(model: ChargeModel, props: unknown) {
  if (model === 'standard') return standardProps.parse(props);
  if (model === 'package') return packageProps.parse(props);
  const g = graduatedProps.parse(props);
  const sorted = [...g.ranges].sort((a, b) => a.from - b.from);
  for (let i = 0; i < sorted.length; i++) {
    const r = sorted[i];
    if (r.to !== null && r.to <= r.from) throw new Error(`Tranche invalide : ${r.from} → ${r.to}`);
    if (i > 0 && sorted[i - 1].to !== r.from) throw new Error('Les tranches doivent être contiguës (to = from suivant)');
    if (r.to === null && i !== sorted.length - 1) throw new Error('Seule la dernière tranche peut être illimitée');
  }
  if (sorted[0].from !== 0) throw new Error('La première tranche doit commencer à 0');
  return { ranges: sorted };
}

export function priceUsage(model: ChargeModel, props: any, quantity: number): number {
  const q = Math.max(0, quantity);
  if (model === 'standard') {
    const p = standardProps.parse(props);
    return Math.round(Math.max(0, q - p.free_units) * p.unit_amount);
  }
  if (model === 'package') {
    const p = packageProps.parse(props);
    const billable = Math.max(0, q - p.free_units);
    return Math.round(Math.ceil(billable / p.package_size) * p.amount);
  }
  const p = graduatedProps.parse(props);
  let total = 0;
  for (const r of p.ranges) {
    const cap = r.to === null ? Infinity : r.to;
    const units = Math.max(0, Math.min(q, cap) - r.from);
    if (units > 0) total += units * r.per_unit + r.flat;
  }
  return Math.round(total);
}
