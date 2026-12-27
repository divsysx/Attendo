export class Percent {
  static readonly BP_PER_PERCENT = 100;
  static readonly BP_FULL = 10_000;
  static readonly MAX_WHOLE_PERCENT = 100;

  static readonly ZERO = new Percent(0);
  static readonly FULL = new Percent(Percent.BP_FULL);
  static readonly DEFAULT_TARGET = new Percent(7500);

  readonly basisPoints: number;

  private constructor(basisPoints: number) {
    this.basisPoints = basisPoints;
  }

  get asDouble(): number {
    return this.basisPoints / Percent.BP_PER_PERCENT;
  }

  get asFraction(): number {
    return this.basisPoints / Percent.BP_FULL;
  }

  compareTo(other: Percent): number {
    return this.basisPoints - other.basisPoints;
  }

  equals(other: Percent): boolean {
    return this.basisPoints === other.basisPoints;
  }

  /**
   * Renders with up to `decimals` places (0..2), dropping trailing zeros so whole
   * numbers read as "75" rather than "75.00" while 82.5 stays "82.5" and 66.67 stays "66.67".
   */
  format(decimals = 2): string {
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 2) {
      throw new Error(`decimals must be 0..2, was ${decimals}`);
    }
    if (decimals === 0) {
      return String(Math.floor((this.basisPoints + 50) / 100));
    }
    let raw: string;
    if (decimals === 1) {
      const tenths = Math.floor((this.basisPoints + 5) / 10);
      const whole = Math.floor(tenths / 10);
      const frac = tenths % 10;
      raw = `${whole}.${frac}`;
    } else {
      const whole = Math.floor(this.basisPoints / 100);
      const frac = this.basisPoints % 100;
      raw = `${whole}.${String(frac).padStart(2, '0')}`;
    }
    return raw.replace(/0+$/, '').replace(/\.$/, '');
  }

  toString(): string {
    return `${this.format()}%`;
  }

  static ofBasisPoints(basisPoints: number): Percent {
    if (!Number.isInteger(basisPoints) || basisPoints < 0) {
      throw new Error(`percent cannot be negative, was ${basisPoints} bp`);
    }
    return new Percent(basisPoints);
  }

  static ofPercent(percent: number): Percent {
    if (!Number.isFinite(percent) || percent < 0) {
      throw new Error(`percent cannot be negative, was ${percent}`);
    }
    return new Percent(Math.round(percent * Percent.BP_PER_PERCENT));
  }

  static ofWholePercent(percent: number): Percent | null {
    if (!Number.isInteger(percent) || percent < 0 || percent > Percent.MAX_WHOLE_PERCENT) {
      return null;
    }
    return new Percent(percent * Percent.BP_PER_PERCENT);
  }

  /**
   * Exact decimal string parser for user-entered target percentages (`0`..`100` with
   * optional `.` and up to 2 decimal digits), using pure integer basis-point arithmetic.
   */
  static parseInput(text: string): Percent | null {
    if (text.length === 0) return null;
    const dotIndex = text.indexOf('.');
    let wholePart: string;
    let fracBp: number;

    if (dotIndex < 0) {
      wholePart = text;
      fracBp = 0;
    } else {
      if (text.indexOf('.', dotIndex + 1) >= 0) return null;
      wholePart = text.slice(0, dotIndex);
      const fracPart = text.slice(dotIndex + 1);
      if (fracPart.length === 0 || fracPart.length > 2) return null;
      if (!isAllAsciiDigits(fracPart)) return null;
      const d0 = fracPart.charCodeAt(0) - 48;
      fracBp = fracPart.length === 1 ? d0 * 10 : d0 * 10 + (fracPart.charCodeAt(1) - 48);
    }

    if (wholePart.length === 0 || wholePart.length > 3) return null;
    if (!isAllAsciiDigits(wholePart)) return null;

    const whole = Number(wholePart);
    const bp = whole * Percent.BP_PER_PERCENT + fracBp;
    return bp >= 0 && bp <= Percent.BP_FULL ? new Percent(bp) : null;
  }

  /**
   * Display-only ratio rounded to nearest basis point, or null when denominator == 0.
   */
  static ofRatio(numerator: number, denominator: number): Percent | null {
    if (denominator === 0) return null;
    if (!Number.isInteger(numerator) || !Number.isInteger(denominator) || numerator < 0 || denominator <= 0) {
      throw new Error(`bad ratio ${numerator}/${denominator}`);
    }
    const num = BigInt(numerator);
    const den = BigInt(denominator);
    const bp = (num * BigInt(Percent.BP_FULL) + den / 2n) / den;
    return new Percent(Number(bp));
  }
}

function isAllAsciiDigits(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 48 || code > 57) return false;
  }
  return true;
}
