package com.attendo.core.community

import java.time.Duration
import java.time.Instant
import java.time.LocalDate

/**
 * When and whether a pending community submission gets retried.
 *
 * The outbox row itself lives in Room in the app module; this is the arithmetic only, so
 * it can be tested without Android: how long to wait after the Nth failed attempt, and
 * when a row stops being retried and becomes the student's to delete or resubmit.
 *
 * Backoff grows exponentially from [BASE_DELAY] up to [MAX_DELAY] so a network that is down
 * for an hour is not hammered every ten seconds, and the cap keeps the schedule honest on
 * the way back up. The attempt cap is a hard stop rather than an unbounded retry, because
 * a submission that has failed five times is something the student should see and decide
 * about, not something the app should quietly keep trying for the rest of the semester.
 */
object OutboxPolicy {

    const val MAX_ATTEMPTS: Int = 5

    /** A PRESENT ("right now") room report queued offline for longer than this is stale. */
    val PRESENT_MAX_STALENESS: Duration = Duration.ofHours(2)

    /** Fixed recheck interval while a replacement claimant's identity is server-frozen. */
    val FROZEN_CHECK_DELAY: Duration = Duration.ofMinutes(15)

    private val BASE_DELAY: Duration = Duration.ofSeconds(30)
    private val MAX_DELAY: Duration = Duration.ofMinutes(15)

    /**
     * How long to wait before attempt [nextAttempt] (1-based: the first retry is attempt 1).
     * 30s, 1m, 2m, 4m, capped at 15m.
     */
    fun delayBeforeAttempt(nextAttempt: Int): Duration {
        require(nextAttempt >= 1) { "attempt numbers start at 1" }
        val shift = (nextAttempt - 1).coerceAtMost(20) // 2^20 s ≈ 12 days; the cap bites first
        val exponential = BASE_DELAY.multipliedBy(1L shl shift)
        return if (exponential > MAX_DELAY) MAX_DELAY else exponential
    }

    /** True while the row still earns automatic retries. */
    fun shouldRetry(failedAttempts: Int): Boolean = failedAttempts < MAX_ATTEMPTS

    /**
     * The instant a row becomes due, given when it last failed. Null when the row is
     * terminal — past the cap — and waiting longer will not help.
     *
     * When [now] is provided and [lastFailureAt] is ahead of [now] (the device clock jumped
     * backward), [lastFailureAt] is clamped to [now] so the row is not trapped waiting until
     * a far-future timestamp.
     */
    fun nextDueAt(lastFailureAt: Instant, failedAttempts: Int, now: Instant? = null): Instant? {
        if (!shouldRetry(failedAttempts)) return null
        val anchor = if (now != null && lastFailureAt.isAfter(now)) now else lastFailureAt
        return anchor.plus(delayBeforeAttempt(failedAttempts + 1))
    }

    /**
     * Next recheck instant for a row paused by `identity_frozen`. Never capped by
     * [MAX_ATTEMPTS] so a 24h transfer freeze does not permanently fail queued reports.
     */
    fun nextFrozenCheckAt(
        frozenAt: Instant,
        lastFailureAt: Instant? = null,
        now: Instant? = null,
    ): Instant {
        val latest = if (lastFailureAt != null && lastFailureAt.isAfter(frozenAt)) lastFailureAt else frozenAt
        val anchor = if (now != null && latest.isAfter(now)) now else latest
        return anchor.plus(FROZEN_CHECK_DELAY)
    }

    /**
     * True when a queued outbox submission has gone stale while offline and must be marked
     * `expired_offline` locally instead of being broadcast as live.
     */
    fun isStaleBeforeSend(
        observationType: CommunityObservationType,
        createdAt: Instant,
        eventDate: LocalDate?,
        targetStartHour: Int?,
        now: Instant,
    ): Boolean = when (observationType) {
        CommunityObservationType.PRESENT ->
            Duration.between(createdAt, now) > PRESENT_MAX_STALENESS
        CommunityObservationType.FUTURE -> {
            if (eventDate == null || targetStartHour == null) {
                false
            } else {
                val slotStart = eventDate.atTime(targetStartHour, 0)
                    .atZone(CommunityRules.CAMPUS_ZONE)
                    .toInstant()
                !now.isBefore(slotStart)
            }
        }
        CommunityObservationType.HISTORICAL,
        CommunityObservationType.UNRECOGNIZED -> false
    }
}
