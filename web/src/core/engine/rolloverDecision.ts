import type { Semester } from '../model';

export type RolloverDecision =
  | { readonly kind: 'EstablishSilently' }
  | { readonly kind: 'None' }
  | { readonly kind: 'RolloverRequired'; readonly current: Semester; readonly bundled: Semester };

export function detectRollover(
  current: Semester | null,
  bundled: Semester,
  hasTrackedData = true,
): RolloverDecision {
  if (current === null) return { kind: 'EstablishSilently' };
  if (current.isAfterTerm(bundled)) return { kind: 'None' };
  if (
    !hasTrackedData &&
    (!current.isSameTermAs(bundled) ||
      current.startDate !== bundled.startDate ||
      current.endDate !== bundled.endDate)
  ) {
    return { kind: 'EstablishSilently' };
  }
  if (current.isSameTermAs(bundled)) return { kind: 'None' };
  return { kind: 'RolloverRequired', current, bundled };
}
