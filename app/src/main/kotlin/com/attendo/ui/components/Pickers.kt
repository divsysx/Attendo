package com.attendo.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDefaults
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SelectableDates
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import com.attendo.core.model.Percent
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import kotlin.math.roundToInt

/**
 * A row of single-choice chips that wraps.
 *
 * Used everywhere a small closed set has to be picked — a start hour, a length in hours,
 * a lecture/practical/tutorial. A dropdown would hide the options; there are never more
 * than a dozen and they all fit on screen.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun <T> ChipChoice(
    options: List<T>,
    selected: T?,
    label: (T) -> String,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
    enabled: (T) -> Boolean = { true },
) {
    FlowRow(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        options.forEach { option ->
            val isSelected = option == selected
            FilterChip(
                selected = isSelected,
                onClick = { onSelect(option) },
                enabled = enabled(option),
                shape = RoundedCornerShape(8.dp),
                colors = FilterChipDefaults.filterChipColors(
                    containerColor = MaterialTheme.colorScheme.surfaceVariant,
                    labelColor = MaterialTheme.colorScheme.onSurface,
                    selectedContainerColor = MaterialTheme.colorScheme.primary,
                    selectedLabelColor = MaterialTheme.colorScheme.onPrimary,
                    selectedLeadingIconColor = MaterialTheme.colorScheme.onPrimary,
                ),
                border = FilterChipDefaults.filterChipBorder(
                    enabled = enabled(option),
                    selected = isSelected,
                    borderColor = MaterialTheme.colorScheme.outlineVariant,
                    borderWidth = 0.5.dp,
                ),
                label = {
                    Text(
                        text = label(option),
                        style = MaterialTheme.typography.labelLarge.copy(fontFeatureSettings = "tnum"),
                    )
                },
            )
        }
    }
}

/**
 * Pure input-state machine for [PercentPicker].
 *
 * Owns [TextFieldValue] directly so every keystroke lands with its exact [TextRange] selection
 * and IME composition intact. Tracks [lastExternalBp] and [pendingEmittedBps] so lagging
 * asynchronous `StateFlow` echoes never overwrite in-progress typing (`"75."`, `"75.0"`, `"75.5"`)
 * or snap the cursor backwards, while genuine external updates (slider drags, loading a different
 * course) still resync the field cleanly.
 */
internal data class PercentPickerFieldState(
    val field: TextFieldValue,
    val lastExternalBp: Int,
    val pendingEmittedBps: List<Int> = emptyList(),
) {
    fun onValueChange(proposed: TextFieldValue): Pair<PercentPickerFieldState, Percent?> {
        if (proposed.text == field.text) {
            return copy(field = proposed) to null
        }

        val typed = proposed.text
        if (typed.isEmpty()) {
            return copy(field = proposed) to null
        }

        val hasOnlyDigitsAndOneDot =
            typed.all { it in '0'..'9' || it == '.' } && typed.count { it == '.' } <= 1
        if (!hasOnlyDigitsAndOneDot || typed.length > MAX_INPUT_LENGTH) {
            return this to null
        }

        val dotIdx = typed.indexOf('.')
        if (dotIdx >= 0 && typed.length - dotIdx - 1 > MAX_DECIMAL_DIGITS) {
            return this to null
        }

        if (typed.endsWith('.')) {
            val whole = typed.dropLast(1)
            val wholeInt = whole.toIntOrNull()
            return if (whole.isNotEmpty() && whole.length <= 3 && wholeInt != null && wholeInt in 0..Percent.MAX_WHOLE_PERCENT) {
                copy(field = proposed) to null
            } else {
                this to null
            }
        }

        val parsed = Percent.parseInput(typed) ?: return this to null
        return copy(
            field = proposed,
            pendingEmittedBps = recordPending(parsed.basisPoints),
        ) to parsed
    }

    fun onSliderChange(dragged: Float): Pair<PercentPickerFieldState, Percent?> {
        val chosen = dragged.roundToInt().coerceIn(0, Percent.MAX_WHOLE_PERCENT)
        val parsed = Percent.ofWholePercent(chosen) ?: return this to null
        val formatted = chosen.toString()
        return copy(
            field = TextFieldValue(formatted, TextRange(formatted.length)),
            pendingEmittedBps = recordPending(parsed.basisPoints),
        ) to parsed
    }

    fun syncExternalValue(external: Percent): PercentPickerFieldState {
        if (external.basisPoints == lastExternalBp) {
            return this
        }
        if (Percent.parseInput(field.text) == external) {
            val matchIdx = pendingEmittedBps.indexOf(external.basisPoints)
            val remaining = if (matchIdx >= 0) pendingEmittedBps.drop(matchIdx + 1) else emptyList()
            return copy(
                lastExternalBp = external.basisPoints,
                pendingEmittedBps = remaining,
            )
        }
        val pendingIdx = pendingEmittedBps.indexOf(external.basisPoints)
        if (pendingIdx >= 0) {
            return copy(
                lastExternalBp = external.basisPoints,
                pendingEmittedBps = pendingEmittedBps.drop(pendingIdx + 1),
            )
        }
        val formatted = external.format(2)
        return PercentPickerFieldState(
            field = TextFieldValue(formatted, TextRange(formatted.length)),
            lastExternalBp = external.basisPoints,
            pendingEmittedBps = emptyList(),
        )
    }

    private fun recordPending(bp: Int): List<Int> {
        val latest = pendingEmittedBps.lastOrNull() ?: lastExternalBp
        return if (bp == latest) pendingEmittedBps else (pendingEmittedBps + bp).takeLast(MAX_PENDING_ECHOES)
    }

    companion object {
        private const val MAX_INPUT_LENGTH = 6 // "100.00"
        private const val MAX_DECIMAL_DIGITS = 2
        private const val MAX_PENDING_ECHOES = 16

        fun initial(value: Percent): PercentPickerFieldState {
            val formatted = value.format(2)
            return PercentPickerFieldState(
                field = TextFieldValue(formatted, TextRange(formatted.length)),
                lastExternalBp = value.basisPoints,
            )
        }

        val Saver: Saver<PercentPickerFieldState, Any> = listSaver(
            save = { state ->
                listOf(
                    state.field.text,
                    state.field.selection.start,
                    state.field.selection.end,
                    state.lastExternalBp,
                )
            },
            restore = { saved ->
                val text = saved[0] as String
                val start = (saved[1] as Int).coerceIn(0, text.length)
                val end = (saved[2] as Int).coerceIn(0, text.length)
                val lastExternalBp = saved[3] as Int
                PercentPickerFieldState(
                    field = TextFieldValue(text, TextRange(start, end)),
                    lastExternalBp = lastExternalBp,
                )
            },
        )
    }
}

/**
 * The target-percentage control: a decimal field (up to 2 decimal places) paired with a
 * whole-percentage slider.
 *
 * This is the only way a target is set anywhere in the app — Attendance Targets, Course
 * Editor, and Course Detail — because a student who has learnt what it looks like on one
 * screen should not have to learn a second shape for the same decision.
 *
 * Typing parses through [Percent.parseInput] in exact integer basis points (`0`..`100`,
 * up to 2 decimals). Dragging the slider snaps cleanly to whole percentages without
 * disturbing an existing decimal target unless the student actually drags or types.
 */
@Composable
fun PercentPicker(
    value: Percent,
    onSelect: (Percent) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    var state by rememberSaveable(stateSaver = PercentPickerFieldState.Saver) {
        mutableStateOf(PercentPickerFieldState.initial(value))
    }

    LaunchedEffect(value.basisPoints) {
        state = state.syncExternalValue(value)
    }

    Column(modifier = modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            OutlinedTextField(
                value = state.field,
                onValueChange = { proposed ->
                    val (next, emitted) = state.onValueChange(proposed)
                    state = next
                    emitted?.let(onSelect)
                },
                enabled = enabled,
                singleLine = true,
                textStyle = LocalTextStyle.current.copy(fontFeatureSettings = "tnum"),
                label = { Text("Target") },
                suffix = { Text("%") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                modifier = Modifier.widthIn(min = 124.dp, max = 148.dp),
            )
            Slider(
                value = value.asDouble.toFloat().coerceIn(0f, Percent.MAX_WHOLE_PERCENT.toFloat()),
                onValueChange = { dragged ->
                    val (next, emitted) = state.onSliderChange(dragged)
                    state = next
                    emitted?.let(onSelect)
                },
                valueRange = 0f..Percent.MAX_WHOLE_PERCENT.toFloat(),
                // 101 stopping places, so the slider snaps cleanly to whole percentages on drag.
                steps = Percent.MAX_WHOLE_PERCENT - 1,
                enabled = enabled,
                colors = SliderDefaults.colors(
                    thumbColor = MaterialTheme.colorScheme.primary,
                    activeTrackColor = MaterialTheme.colorScheme.primary,
                    inactiveTrackColor = MaterialTheme.colorScheme.surfaceVariant,
                    activeTickColor = MaterialTheme.colorScheme.onPrimary.copy(alpha = 0.25f),
                    inactiveTickColor = MaterialTheme.colorScheme.outlineVariant,
                ),
                modifier = Modifier
                    .weight(1f)
                    .semantics { contentDescription = "Target percentage slider" },
            )
        }
    }
}

/**
 * The Material date picker, wrapped so callers deal in [LocalDate].
 *
 * The picker speaks in UTC-midnight millis, which is a trap worth hiding once rather than
 * getting subtly wrong per screen: converting through the device zone shifts the date by a
 * day either side of midnight for anyone east or west of UTC.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AttendoDatePickerDialog(
    initial: LocalDate,
    onPick: (LocalDate) -> Unit,
    onDismiss: () -> Unit,
    earliest: LocalDate? = null,
    latest: LocalDate? = null,
) {
    val limits = remember(earliest, latest) {
        object : SelectableDates {
            override fun isSelectableDate(utcTimeMillis: Long): Boolean {
                val date = utcTimeMillis.toUtcLocalDate()
                return (earliest == null || !date.isBefore(earliest)) &&
                    (latest == null || !date.isAfter(latest))
            }
        }
    }
    val pickerState = rememberDatePickerState(
        initialSelectedDateMillis = initial.toUtcMillis(),
        selectableDates = limits,
    )

    val pickerColors = DatePickerDefaults.colors(
        containerColor = MaterialTheme.colorScheme.surface,
    )

    DatePickerDialog(
        onDismissRequest = onDismiss,
        colors = pickerColors,
        confirmButton = {
            TextButton(
                onClick = {
                    pickerState.selectedDateMillis?.let { onPick(it.toUtcLocalDate()) }
                    onDismiss()
                },
                enabled = pickerState.selectedDateMillis != null,
            ) {
                Text("Select")
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("Cancel") }
        },
    ) {
        DatePicker(state = pickerState, colors = pickerColors)
    }
}

/** Midnight UTC, which is the only thing the Material picker understands. */
fun LocalDate.toUtcMillis(): Long =
    atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()

fun Long.toUtcLocalDate(): LocalDate =
    Instant.ofEpochMilli(this).atZone(ZoneOffset.UTC).toLocalDate()
