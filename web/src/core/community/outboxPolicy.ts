import { epochMsFromIstLocal, type IsoDate } from '../model/date';
import { CommunityObservationType } from './communityModels';

const BASE_DELAY_MS = 30 * 1000;
const MAX_DELAY_MS = 15 * 60 * 1000;

/**
 * Pure outbox retry & staleness policy mirroring `OutboxPolicy.kt`.
 */
export const OutboxPolicy = {
  MAX_ATTEMPTS: 5,
  PRESENT_MAX_STALENESS_MS: 2 * 3600 * 1000,
  FROZEN_CHECK_DELAY_MS: 15 * 60 * 1000,

  /** 30s, 1m, 2m, 4m, 8m, capped at 15m (1-based nextAttempt). */
  delayBeforeAttemptMs(nextAttempt: number): number {
    if (nextAttempt < 1) {
      throw new RangeError('attempt numbers start at 1');
    }
    const shift = Math.min(nextAttempt - 1, 20);
    const exponential = BASE_DELAY_MS * (1 << shift);
    return Math.min(exponential, MAX_DELAY_MS);
  },

  shouldRetry(failedAttempts: number): boolean {
    return failedAttempts < OutboxPolicy.MAX_ATTEMPTS;
  },

  nextDueAt(
    lastFailureAtMs: number,
    failedAttempts: number,
    nowMs: number | null = null,
  ): number | null {
    if (!OutboxPolicy.shouldRetry(failedAttempts)) return null;
    const anchor = nowMs !== null && lastFailureAtMs > nowMs ? nowMs : lastFailureAtMs;
    return anchor + OutboxPolicy.delayBeforeAttemptMs(failedAttempts + 1);
  },

  nextFrozenCheckAt(
    frozenAtMs: number,
    lastFailureAtMs: number | null = null,
    nowMs: number | null = null,
  ): number {
    const latest =
      lastFailureAtMs !== null && lastFailureAtMs > frozenAtMs ? lastFailureAtMs : frozenAtMs;
    const anchor = nowMs !== null && latest > nowMs ? nowMs : latest;
    return anchor + OutboxPolicy.FROZEN_CHECK_DELAY_MS;
  },

  isStaleBeforeSend(
    observationType: CommunityObservationType,
    createdAtMs: number,
    eventDate: IsoDate | null,
    targetStartHour: number | null,
    nowMs: number,
  ): boolean {
    switch (observationType) {
      case CommunityObservationType.PRESENT:
        return nowMs - createdAtMs > OutboxPolicy.PRESENT_MAX_STALENESS_MS;
      case CommunityObservationType.FUTURE: {
        if (eventDate === null || targetStartHour === null) return false;
        const slotStart = epochMsFromIstLocal(eventDate, targetStartHour, 0);
        return nowMs >= slotStart;
      }
      case CommunityObservationType.HISTORICAL:
      case CommunityObservationType.UNRECOGNIZED:
        return false;
    }
  },
} as const;
