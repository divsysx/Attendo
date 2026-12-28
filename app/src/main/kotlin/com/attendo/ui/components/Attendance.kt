package com.attendo.ui.components

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.attendo.core.engine.DayMark
import com.attendo.core.engine.MonthGrid
import com.attendo.core.engine.TargetAdvice
import com.attendo.core.engine.TermTargetAdvice
import com.attendo.core.engine.TermTargetStatus
import com.attendo.core.engine.Tally
import com.attendo.core.model.Percent
import com.attendo.core.model.SessionKind
import com.attendo.ui.display
import com.attendo.ui.hours
import com.attendo.ui.initial
import com.attendo.ui.theme.LocalIsDarkTheme
import com.attendo.ui.theme.LocalReducedMotion
import com.attendo.ui.theme.bands
import java.time.LocalDate

/**
 * The hero figure at the top of the dashboard and of each course.
 *
 * Prints the tally beside the percentage on purpose: "78.8%" alone invites the question
 * this app exists to answer, and "52 of 66 hours" answers it. Uses a smooth `180ms`
 * numeric roll and `240ms` animated Target Margin Gauge (both gated by [LocalReducedMotion]).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PercentHeadline(
    percent: Percent?,
    tally: Tally,
    target: Percent,
    modifier: Modifier = Modifier,
    label: String? = null,
    marginPill: (@Composable () -> Unit)? = null,
    animateRoll: Boolean = true,
) {
    val reducedMotion = LocalReducedMotion.current
    val displayText = percent.display()
    val slideOffsetPx = with(LocalDensity.current) { 8.dp.roundToPx() }

    Column(modifier = modifier.fillMaxWidth()) {
        if (label != null || marginPill != null) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (label != null) {
                    Text(
                        text = label,
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.weight(1f),
                    )
                } else {
                    Spacer(Modifier.weight(1f))
                }
                marginPill?.invoke()
            }
            Spacer(Modifier.height(6.dp))
        }
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            if (animateRoll && !reducedMotion) {
                AnimatedContent(
                    targetState = displayText,
                    transitionSpec = {
                        (slideInVertically(
                            animationSpec = tween(180, easing = FastOutSlowInEasing),
                            initialOffsetY = { slideOffsetPx },
                        ) + fadeIn(tween(180))) togetherWith
                            (slideOutVertically(
                                animationSpec = tween(140, easing = FastOutSlowInEasing),
                                targetOffsetY = { -slideOffsetPx },
                            ) + fadeOut(tween(120)))
                    },
                    label = "percentNumericRoll",
                ) { text ->
                    Text(
                        text = text,
                        style = MaterialTheme.typography.displaySmall,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                    )
                }
            } else {
                Text(
                    text = displayText,
                    style = MaterialTheme.typography.displaySmall,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                )
            }
            Text(
                text = if (tally.isEmpty) "No classes held yet" else "${tally.unitsAttended} of ${hours(tally.unitsHeld)}",
                style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 2,
                modifier = Modifier
                    .align(Alignment.Bottom)
                    .padding(bottom = 5.dp),
            )
        }
        Spacer(Modifier.height(10.dp))
        AttendanceBar(
            tally = tally,
            target = target,
            height = 8.dp,
        )
    }
}

/**
 * Calm sentence-case margin pill for the Overall Ledger Card (e.g. `+4h safe`, `Need 3h`,
 * `Target met`, `Target missed`). Never shouts in `ALL CAPS` and preserves exact fractional targets.
 */
@Composable
fun TermMarginPill(
    advice: TermTargetAdvice,
    modifier: Modifier = Modifier,
) {
    val (label, container, content) = when (advice.status) {
        TermTargetStatus.NO_TARGET -> Triple(
            "No target",
            MaterialTheme.colorScheme.surfaceVariant,
            MaterialTheme.colorScheme.onSurfaceVariant,
        )

        TermTargetStatus.NO_CLASSES_HELD -> Triple(
            if (advice.termEnded) "Term ended" else "Target ${advice.advice.target.format(2)}%",
            MaterialTheme.colorScheme.surfaceVariant,
            MaterialTheme.colorScheme.onSurfaceVariant,
        )

        TermTargetStatus.TERM_ENDED_MET -> Triple(
            "Target met",
            bands.full,
            bands.onFull,
        )

        TermTargetStatus.TERM_ENDED_MISSED,
        TermTargetStatus.UNREACHABLE_IN_SCHEDULED_CLASSES,
        -> Triple(
            "Target missed",
            bands.absent,
            bands.onAbsent,
        )

        TermTargetStatus.ON_TRACK -> {
            val text = when {
                advice.remainingScheduledUnits == 0 -> "Target met"
                advice.effectiveUnitsCanSkip == 0 -> "0h to spare"
                else -> "${advice.effectiveUnitsCanSkip}h to spare"
            }
            Triple(text, bands.full, bands.onFull)
        }

        TermTargetStatus.CATCH_UP_POSSIBLE -> Triple(
            "Need ${advice.advice.unitsMustAttend}h",
            bands.absent,
            bands.onAbsent,
        )
    }

    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(999.dp),
        color = container,
        contentColor = content,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
            maxLines = 1,
            softWrap = false,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
        )
    }
}

/**
 * Target Margin Gauge — a threshold meter with a crisp notch at the exact target.
 *
 * Uses exact integer basis-point arithmetic (`a * 10000 >= t * h`) rather than rounded
 * display percentages, so `5999/8000` (displays `75.0%`) strictly renders crimson below `75%`.
 * Fill animates smoothly over `240ms` (instant under [LocalReducedMotion]).
 */
@Composable
fun AttendanceBar(
    tally: Tally,
    target: Percent,
    modifier: Modifier = Modifier,
    height: Dp = 8.dp,
) {
    val reducedMotion = LocalReducedMotion.current
    val hasHeld = tally.unitsHeld > 0
    val meets = hasHeld &&
        tally.unitsAttended.toLong() * 10_000L >= target.basisPoints.toLong() * tally.unitsHeld.toLong()
    val rawFraction = if (hasHeld) {
        (tally.unitsAttended.toFloat() / tally.unitsHeld.toFloat()).coerceIn(0f, 1f)
    } else {
        0f
    }
    val animatedFraction by animateFloatAsState(
        targetValue = rawFraction,
        animationSpec = if (reducedMotion) snap() else tween(240, easing = FastOutSlowInEasing),
        label = "targetMarginGaugeFill",
    )
    val fill = when {
        !hasHeld -> MaterialTheme.colorScheme.outlineVariant
        meets -> bands.fullFg
        else -> bands.absentFg
    }
    val track = MaterialTheme.colorScheme.surfaceVariant
    val notch = MaterialTheme.colorScheme.onSurface
    val notchEdge = MaterialTheme.colorScheme.background

    Canvas(
        modifier = modifier
            .fillMaxWidth()
            .height(height),
    ) {
        val radius = CornerRadius(size.height / 2f)
        drawRoundRect(color = track, cornerRadius = radius)
        if (animatedFraction > 0f) {
            drawRoundRect(
                color = fill,
                size = Size(size.width * animatedFraction.coerceIn(0f, 1f), size.height),
                cornerRadius = radius,
            )
        }
        if (target.basisPoints > 0) {
            drawTargetNotch(target.asFraction, notch, notchEdge)
        }
    }
}

private fun DrawScope.drawTargetNotch(fraction: Float, color: Color, edge: Color) {
    val width = 2.dp.toPx()
    val x = (size.width * fraction.coerceIn(0f, 1f) - width / 2f)
        .coerceIn(0f, size.width - width)
    // Keep the marker readable over both the neutral track and a filled bar.
    val stroke = 1.dp.toPx()
    val left = (x - stroke).coerceAtLeast(0f)
    val right = (x + width + stroke).coerceAtMost(size.width)
    drawRect(color = edge, topLeft = Offset(left, 0f), size = Size(right - left, size.height))
    drawRoundRect(
        color = color,
        topLeft = Offset(x, 0f),
        size = Size(width, size.height),
        cornerRadius = CornerRadius(width / 2f),
    )
}

/**
 * Formats term-bounded target guidance while preserving exact fractional targets (basis points)
 * and never suggesting future classes after `termEnd` or beyond remaining scheduled units.
 */
internal fun formatTermTargetAdvice(termAdvice: TermTargetAdvice): String {
    val advice = termAdvice.advice
    val targetText = advice.target.format(2)
    return when (termAdvice.status) {
        TermTargetStatus.NO_CLASSES_HELD -> if (termAdvice.termEnded) {
            "No classes held"
        } else {
            "$targetText% target · No classes held yet"
        }

        TermTargetStatus.NO_TARGET -> "No target set"

        TermTargetStatus.TERM_ENDED_MET -> "$targetText% target met"

        TermTargetStatus.TERM_ENDED_MISSED -> "$targetText% target missed"

        TermTargetStatus.ON_TRACK -> if (termAdvice.remainingScheduledUnits == 0) {
            "$targetText% target met · No classes left"
        } else {
            "You can miss ${hours(termAdvice.effectiveUnitsCanSkip)} and still meet $targetText%."
        }

        TermTargetStatus.CATCH_UP_POSSIBLE ->
            "Attend the next ${hours(advice.unitsMustAttend)} to reach $targetText%"

        TermTargetStatus.UNREACHABLE_IN_SCHEDULED_CLASSES -> when {
            !advice.targetReachable ->
                "$targetText% target missed"
            termAdvice.remainingScheduledUnits == 0 ->
                "$targetText% target missed · no classes left"
            else ->
                "$targetText% target missed · need ${hours(advice.unitsMustAttend)} " +
                    "(${hours(termAdvice.remainingScheduledUnits)} left)"
        }
    }
}

/**
 * The one line of guidance under a percentage: term-bounded reachability, how much can still
 * be missed, or how much must be attended to climb back.
 */
@Composable
fun TargetAdviceLine(
    advice: TermTargetAdvice,
    modifier: Modifier = Modifier,
    text: String = formatTermTargetAdvice(advice),
) {
    val color = when (advice.status) {
        TermTargetStatus.TERM_ENDED_MISSED,
        TermTargetStatus.CATCH_UP_POSSIBLE,
        TermTargetStatus.UNREACHABLE_IN_SCHEDULED_CLASSES,
        -> bands.absentFg

        else -> MaterialTheme.colorScheme.onSurfaceVariant
    }
    Text(
        text = text,
        style = MaterialTheme.typography.bodySmall,
        color = color,
        maxLines = 2,
        modifier = modifier,
    )
}

@Composable
fun TargetAdviceLine(
    advice: TargetAdvice,
    modifier: Modifier = Modifier,
) {
    val targetText = advice.target.format(2)
    val text = when {
        advice.current == null ->
            "$targetText% target · No classes held yet"
        !advice.targetReachable ->
            "$targetText% target is out of reach"
        advice.meetsTarget && advice.unitsCanSkip == Int.MAX_VALUE ->
            "No target set"
        advice.meetsTarget ->
            "You can miss ${hours(advice.unitsCanSkip)} and still meet $targetText%."
        else ->
            "Attend the next ${hours(advice.unitsMustAttend)} to reach $targetText%"
    }
    Text(
        text = text,
        style = MaterialTheme.typography.bodySmall,
        color = if (advice.meetsTarget || advice.current == null) {
            MaterialTheme.colorScheme.onSurfaceVariant
        } else {
            bands.absentFg
        },
        maxLines = 2,
        modifier = modifier,
    )
}

/**
 * Tactile per-hour toggle pills — `>= 44dp` touch height, `0.97x` press scale, crisp haptic
 * tap feedback, and clear checkmark + fill semantics so colour is never the sole signifier.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun UnitToggles(
    labels: List<String>,
    isAttended: (Int) -> Boolean,
    onToggle: (Int) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    disabledContainerColor: Color = MaterialTheme.colorScheme.surfaceVariant,
) {
    val haptics = LocalHapticFeedback.current
    val reducedMotion = LocalReducedMotion.current
    FlowRow(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        labels.forEachIndexed { index, label ->
            val attended = isAttended(index)
            val interactionSource = remember { MutableInteractionSource() }
            val container = when {
                !enabled && attended -> bands.full.copy(alpha = 0.55f)
                !enabled -> disabledContainerColor
                attended -> bands.full
                else -> MaterialTheme.colorScheme.surfaceVariant
            }
            val content = if (attended) bands.onFull else MaterialTheme.colorScheme.onSurfaceVariant
            Surface(
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .tactilePressScale(interactionSource)
                    .clip(RoundedCornerShape(8.dp))
                    .toggleable(
                        value = attended,
                        enabled = enabled,
                        role = Role.Checkbox,
                        interactionSource = interactionSource,
                        indication = null,
                        onValueChange = {
                            if (!reducedMotion) {
                                haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                            }
                            onToggle(index)
                        },
                    ),
                shape = RoundedCornerShape(8.dp),
                color = container,
                contentColor = content,
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    if (attended) {
                        Icon(
                            imageVector = Icons.Filled.Check,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                        )
                    }
                    Text(
                        text = label,
                        style = MaterialTheme.typography.labelLarge.copy(
                            fontWeight = if (attended) FontWeight.SemiBold else FontWeight.Medium,
                        ),
                        maxLines = 1,
                    )
                }
            }
        }
    }
}

/** A dot in a [DayMark]'s colour with non-colour cues for greyscale legibility. */
@Composable
fun MarkSwatch(
    mark: DayMark,
    modifier: Modifier = Modifier,
    size: Dp = 10.dp,
) {
    val emptyOutline = MaterialTheme.colorScheme.outline
    val notCountedStroke = bands.onNotCounted
    val cancelledStroke = bands.onCancelled
    Box(
        modifier = modifier
            .size(size)
            .clip(CircleShape)
            .background(
                when (mark) {
                    DayMark.NO_CLASS -> Color.Transparent
                    DayMark.NOT_COUNTED -> bands.notCounted
                    DayMark.ALL_CANCELLED -> bands.cancelled
                    else -> bands.fgOnSurfaceFor(mark)
                },
            )
            .drawBehind {
                when (mark) {
                    DayMark.NO_CLASS -> drawCircle(
                        color = emptyOutline,
                        style = Stroke(width = 1.dp.toPx()),
                    )

                    DayMark.NOT_COUNTED -> drawCircle(
                        color = notCountedStroke,
                        style = Stroke(
                            width = 1.25.dp.toPx(),
                            pathEffect = PathEffect.dashPathEffect(
                                floatArrayOf(2.dp.toPx(), 1.5.dp.toPx()),
                                0f,
                            ),
                        ),
                    )

                    DayMark.ALL_CANCELLED -> drawLine(
                        color = cancelledStroke,
                        start = Offset(0f, this.size.height),
                        end = Offset(this.size.width, 0f),
                        strokeWidth = 1.dp.toPx(),
                    )

                    else -> Unit
                }
            },
    )
}

/** Says what the calendar's colours mean. Without it the grid is decoration. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun BandLegend(
    grid: MonthGrid,
    modifier: Modifier = Modifier,
) {
    val shown = listOf(
        DayMark.FULL to "Full",
        DayMark.PARTIAL to "Partial",
        DayMark.ABSENT to "Missed",
        DayMark.AWAITING_REVIEW to "To mark",
        DayMark.ALL_CANCELLED to "Cancelled",
        DayMark.NOT_COUNTED to "Not counted",
    ).filter { (mark, _) -> grid.countOf(mark) > 0 }

    FlowRow(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        shown.forEach { (mark, label) ->
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                MarkSwatch(mark)
                Text(
                    text = "$label ${grid.countOf(mark)}",
                    style = MaterialTheme.typography.labelSmall.copy(fontFeatureSettings = "tnum"),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    softWrap = false,
                )
            }
        }
    }
}

/** The colour-coded month grid. */
@Composable
fun MonthCalendar(
    grid: MonthGrid,
    modifier: Modifier = Modifier,
    today: LocalDate? = null,
    selected: LocalDate? = null,
    onSelect: (LocalDate) -> Unit = {},
) {
    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Row(Modifier.fillMaxWidth()) {
            grid.weekdayOrder.forEach { day ->
                Text(
                    text = day.initial(),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.weight(1f),
                )
            }
        }
        grid.weeks.forEach { week ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                week.forEach { cell ->
                    val date = cell.date
                    if (date == null) {
                        Box(Modifier.weight(1f).aspectRatio(1f))
                    } else {
                        DayCell(
                            date = date,
                            mark = cell.mark,
                            pending = (cell.day?.unitsAwaitingReview ?: 0) > 0 &&
                                (today == null || !date.isAfter(today)),
                            isToday = date == today,
                            isSelected = date == selected,
                            onClick = { onSelect(date) },
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun DayCell(
    date: LocalDate,
    mark: DayMark,
    pending: Boolean,
    isToday: Boolean,
    isSelected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val container = bands.containerFor(mark)
    val content = if (mark == DayMark.NO_CLASS) {
        MaterialTheme.colorScheme.onSurfaceVariant
    } else {
        bands.contentFor(mark)
    }
    val cancelledHairline = bands.onCancelled.copy(alpha = if (LocalIsDarkTheme.current) 0.16f else 0.14f)
    val notCountedBorder = bands.onNotCounted
    val markLabel = when (mark) {
        DayMark.FULL -> "Full attendance"
        DayMark.PARTIAL -> "Partial attendance"
        DayMark.ABSENT -> "Missed"
        DayMark.AWAITING_REVIEW -> "Awaiting review"
        DayMark.ALL_CANCELLED -> "All cancelled"
        DayMark.NOT_COUNTED -> "Not counted"
        DayMark.NO_CLASS -> "No class"
    }
    val monthLabel = date.month.name.lowercase().replaceFirstChar(Char::uppercase)

    Box(
        modifier = modifier
            .aspectRatio(1f)
            .clip(RoundedCornerShape(6.dp))
            .background(container)
            .drawBehind {
                when (mark) {
                    DayMark.ALL_CANCELLED -> {
                        // 45° diagonal hairline wash so cancelled days stay distinct from
                        // NOT_COUNTED and NO_CLASS in greyscale.
                        val step = 7.dp.toPx()
                        val stroke = 1.dp.toPx()
                        var offset = -size.height
                        while (offset < size.width) {
                            drawLine(
                                color = cancelledHairline,
                                start = Offset(offset, size.height),
                                end = Offset(offset + size.height, 0f),
                                strokeWidth = stroke,
                            )
                            offset += step
                        }
                    }

                    DayMark.NOT_COUNTED -> {
                        val strokePx = 1.5.dp.toPx()
                        val radius = 6.dp.toPx()
                        drawRoundRect(
                            color = notCountedBorder,
                            topLeft = Offset(strokePx / 2f, strokePx / 2f),
                            size = Size(size.width - strokePx, size.height - strokePx),
                            cornerRadius = CornerRadius(radius, radius),
                            style = Stroke(
                                width = strokePx,
                                pathEffect = PathEffect.dashPathEffect(
                                    floatArrayOf(3.5.dp.toPx(), 2.5.dp.toPx()),
                                    0f,
                                ),
                            ),
                        )
                    }

                    else -> Unit
                }
            }
            .then(
                when {
                    isSelected -> Modifier.border(
                        2.dp,
                        MaterialTheme.colorScheme.primary,
                        RoundedCornerShape(6.dp),
                    )
                    isToday -> Modifier.border(
                        1.5.dp,
                        MaterialTheme.colorScheme.onSurface,
                        RoundedCornerShape(6.dp),
                    )
                    else -> Modifier
                }
            )
            .semantics {
                role = Role.Button
                selected = isSelected
                contentDescription = "${date.dayOfMonth} $monthLabel, $markLabel" +
                    if (pending) ", awaiting review" else ""
            }
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = date.dayOfMonth.toString(),
            style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"),
            fontWeight = if (isToday) FontWeight.Bold else FontWeight.Normal,
            color = content,
        )
        if (pending) {
            Box(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = 2.dp)
                    .size(4.dp)
                    .clip(CircleShape)
                    .background(bands.pendingFg),
            )
        } else if (mark == DayMark.PARTIAL) {
            Box(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = 2.dp)
                    .size(width = 10.dp, height = 2.dp)
                    .clip(RoundedCornerShape(999.dp))
                    .background(bands.partialFg),
            )
        }
    }
}

/** "(P)" / "(T)" as a quiet tag next to a slot. Lectures get nothing, as in the grid. */
@Composable
fun KindTag(kind: SessionKind, modifier: Modifier = Modifier) {
    if (kind == SessionKind.LECTURE) return
    Text(
        text = kind.timetableTag.trim(),
        style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = modifier
            .clip(RoundedCornerShape(6.dp))
            .background(MaterialTheme.colorScheme.surfaceVariant)
            .padding(horizontal = 5.dp, vertical = 1.dp),
    )
}
