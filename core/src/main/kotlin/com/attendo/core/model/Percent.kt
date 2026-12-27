package com.attendo.core.model

/**
 * A percentage held as an exact integer number of basis points (1 bp = 0.01%).
 *
 * Attendance is compared *at* a threshold — "am I still above 75%?" — and binary
 * floating point cannot represent 75/100 exactly. A student sitting on precisely
 * 60 of 80 units must never be told they are below 75% because the double came
 * out as 74.99999999999999. Basis points keep every threshold comparison and
 * every "how many can I skip" answer in exact integer arithmetic.
 *
 * Note that [ofRatio] *rounds* to the nearest basis point and is therefore for
 * display only. The engine never compares rounded percentages: it cross-multiplies
 * the raw unit counts instead. See [com.attendo.core.engine.AttendanceEngine].
 */
@JvmInline
value class Percent private constructor(val basisPoints: Int) : Comparable<Percent> {

    val asDouble: Double get() = basisPoints / BP_PER_PERCENT.toDouble()

    /** 0f..1f, handy for Compose progress indicators. */
    val asFraction: Float get() = basisPoints / BP_FULL.toFloat()

    override fun compareTo(other: Percent): Int = basisPoints.compareTo(other.basisPoints)

    /**
     * Renders with up to [decimals] places, dropping trailing zeros so whole
     * numbers read as "75" rather than "75.00" while 82.5 stays "82.5" and 66.67 stays "66.67".
     */
    fun format(decimals: Int = 2): String {
        require(decimals in 0..2) { "decimals must be 0..2, was $decimals" }
        // Locale.ROOT, not the device locale: a comma decimal separator would break
        // both the layout and every string assertion in the tests.
        val raw = String.format(java.util.Locale.ROOT, "%.${decimals}f", asDouble)
        return if (decimals == 0) raw else raw.trimEnd('0').trimEnd('.')
    }

    override fun toString(): String = "${format()}%"

    companion object {
        /** Basis points in one percent. */
        const val BP_PER_PERCENT: Int = 100

        /** Basis points in 100%. */
        const val BP_FULL: Int = 10_000

        val ZERO: Percent = Percent(0)
        val FULL: Percent = Percent(BP_FULL)

        /** The threshold most Delhi University programmes enforce. */
        val DEFAULT_TARGET: Percent = ofPercent(75.0)

        fun ofBasisPoints(basisPoints: Int): Percent {
            require(basisPoints >= 0) { "percent cannot be negative, was $basisPoints bp" }
            return Percent(basisPoints)
        }

        fun ofPercent(percent: Double): Percent {
            require(percent >= 0.0) { "percent cannot be negative, was $percent" }
            return Percent(Math.round(percent * BP_PER_PERCENT).toInt())
        }

        /**
         * A whole percentage the student typed, or null when it is not one they may set.
         *
         * This is the gate the target pickers go through. It is deliberately total and
         * deliberately returns null rather than clamping: "150" is a typo, and turning it
         * into 100% silently would leave the field showing a number the target does not
         * have. Every value from 0 to 100 is valid, including both ends — a student may
         * genuinely want a target of 0 ("I only care that classes happened") or 100.
         */
        fun ofWholePercent(percent: Int): Percent? =
            if (percent in 0..MAX_WHOLE_PERCENT) Percent(percent * BP_PER_PERCENT) else null

        /** The highest whole percentage a target may be set to. */
        const val MAX_WHOLE_PERCENT: Int = 100

        /**
         * Exact decimal string parser for user-entered target percentages (`0`..`100` with
         * optional `.` and up to 2 decimal digits), using pure integer basis-point arithmetic.
         *
         * Returns `null` rather than clamping or rounding on out-of-range (`> 100`, negative),
         * >2 decimal digits, or malformed input.
         */
        fun parseInput(text: String): Percent? {
            if (text.isEmpty()) return null
            val dotIndex = text.indexOf('.')
            val wholePart: String
            val fracBp: Int
            if (dotIndex < 0) {
                wholePart = text
                fracBp = 0
            } else {
                // Reject multiple dots, missing whole part (".5"), or empty/overlong fraction ("75.", "75.125").
                if (text.indexOf('.', dotIndex + 1) >= 0) return null
                wholePart = text.substring(0, dotIndex)
                val fracPart = text.substring(dotIndex + 1)
                if (fracPart.isEmpty() || fracPart.length > 2) return null
                if (!fracPart.all { it in '0'..'9' }) return null
                fracBp = if (fracPart.length == 1) {
                    (fracPart[0] - '0') * 10
                } else {
                    (fracPart[0] - '0') * 10 + (fracPart[1] - '0')
                }
            }
            if (wholePart.isEmpty() || wholePart.length > 3) return null
            if (!wholePart.all { it in '0'..'9' }) return null
            val whole = wholePart.toInt()
            val bp = whole * BP_PER_PERCENT + fracBp
            return if (bp in 0..BP_FULL) Percent(bp) else null
        }

        /**
         * Rounds [numerator]/[denominator] to the nearest basis point, or returns
         * null when nothing has been held yet — an undefined percentage is a real
         * state ("no classes yet") and must not silently become 0%.
         */
        fun ofRatio(numerator: Int, denominator: Int): Percent? {
            if (denominator == 0) return null
            require(numerator >= 0 && denominator > 0) {
                "bad ratio $numerator/$denominator"
            }
            val bp = (numerator.toLong() * BP_FULL + denominator / 2) / denominator
            return Percent(bp.toInt())
        }
    }
}
