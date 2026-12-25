export class UnitMask {
  static readonly MAX_UNITS = 12;
  static readonly NONE = new UnitMask(0);

  readonly bits: number;

  constructor(bits: number) {
    this.bits = bits | 0;
  }

  isAttended(unitIndex: number): boolean {
    return unitIndex >= 0 && unitIndex < UnitMask.MAX_UNITS && (this.bits & (1 << unitIndex)) !== 0;
  }

  with(unitIndex: number, attended: boolean): UnitMask {
    requireValidIndex(unitIndex);
    const bit = 1 << unitIndex;
    return new UnitMask(attended ? this.bits | bit : this.bits & ~bit);
  }

  toggled(unitIndex: number): UnitMask {
    return this.with(unitIndex, !this.isAttended(unitIndex));
  }

  countAttended(units: number): number {
    return popcount(this.bits & rangeMask(units));
  }

  clampedTo(units: number): UnitMask {
    return new UnitMask(this.bits & rangeMask(units));
  }

  attendedIndices(units: number): number[] {
    const clamped = Math.max(0, Math.min(units, UnitMask.MAX_UNITS));
    const result: number[] = [];
    for (let i = 0; i < clamped; i++) {
      if (this.isAttended(i)) result.push(i);
    }
    return result;
  }

  isFullyAttended(units: number): boolean {
    return units > 0 && this.countAttended(units) === units;
  }

  isFullyMissed(units: number): boolean {
    return this.countAttended(units) === 0;
  }

  equals(other: UnitMask): boolean {
    return this.bits === other.bits;
  }

  static allPresent(units: number): UnitMask {
    return new UnitMask(rangeMask(units));
  }

  static of(...attendedIndices: number[]): UnitMask {
    let acc = UnitMask.NONE;
    for (const index of attendedIndices) {
      acc = acc.with(index, true);
    }
    return acc;
  }
}

function rangeMask(units: number): number {
  if (units <= 0) return 0;
  return (1 << Math.min(units, UnitMask.MAX_UNITS)) - 1;
}

function requireValidIndex(unitIndex: number): void {
  if (!Number.isInteger(unitIndex) || unitIndex < 0 || unitIndex >= UnitMask.MAX_UNITS) {
    throw new Error(`unit index must be 0..${UnitMask.MAX_UNITS - 1}, was ${unitIndex}`);
  }
}

function popcount(n: number): number {
  let x = n >>> 0;
  let count = 0;
  while (x !== 0) {
    x &= x - 1;
    count++;
  }
  return count;
}
