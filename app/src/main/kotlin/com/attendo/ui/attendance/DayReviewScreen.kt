package com.attendo.ui.attendance

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.attendo.core.engine.DayMark
import com.attendo.core.model.AcademicCalendar
import com.attendo.core.model.CancellationReason
import com.attendo.core.model.Course
import com.attendo.core.model.SessionKind
import com.attendo.core.model.TimeGrid
import com.attendo.ui.AttendoIcons
import com.attendo.ui.classes
import com.attendo.ui.components.AttendoDatePickerDialog
import com.attendo.ui.components.AttendoTopBar
import com.attendo.ui.components.ChipChoice
import com.attendo.ui.components.EmptyState
import com.attendo.ui.components.GroupedTonalCard
import com.attendo.ui.components.KindTag
import com.attendo.ui.components.LoadingPane
import com.attendo.ui.components.MarkSwatch
import com.attendo.ui.components.UnitToggles
import com.attendo.ui.components.tactilePressScale
import com.attendo.ui.fullLabel
import com.attendo.ui.hourLabel
import com.attendo.ui.hours
import com.attendo.ui.label
import com.attendo.ui.longLabel
import com.attendo.ui.notTeachingReason
import com.attendo.ui.originLabel
import com.attendo.ui.relativeLabel
import com.attendo.ui.shortLabel
import com.attendo.ui.theme.CodeRailStyle
import com.attendo.ui.theme.LocalReducedMotion
import com.attendo.ui.theme.bands
import java.time.LocalDate

/**
 * One day, marked.
 *
 * Decluttered proportional session cards: clean metadata + monospace time rail + one calm
 * segmented primary control (`Present` / `Absent` / `Cancel`), with multi-hour split pills
 * revealed cleanly via `"Split"` (and kept visible + disabled on cancelled classes).
 */
@Composable
fun DayReviewScreen(
    date: LocalDate,
    onBack: () -> Unit,
    onOpenCourse: (Long) -> Unit = {},
    viewModel: DayReviewViewModel = viewModel(
        factory = DayReviewViewModel.factory(date),
    ),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    var dialog by remember { mutableStateOf<DayDialog?>(null) }
    var dialogNonce by rememberSaveable { mutableIntStateOf(0) }
    val openDialog: (DayDialog) -> Unit = { next ->
        dialogNonce += 1
        dialog = next
    }
    val listState = rememberLazyListState()
    val scrolled by remember {
        derivedStateOf {
            listState.firstVisibleItemIndex > 0 || listState.firstVisibleItemScrollOffset > 0
        }
    }

    Column(Modifier.fillMaxSize()) {
        AttendoTopBar(
            title = state.date.relativeLabel(state.today),
            subtitle = state.date.longLabel(),
            onBack = onBack,
            showDivider = scrolled,
            actions = {
                if (state.date != state.today) {
                    IconButton(onClick = viewModel::goToToday) {
                        Icon(AttendoIcons.Today, contentDescription = "Jump to today")
                    }
                }
                IconButton(onClick = { openDialog(DayDialog.PickDate) }) {
                    Icon(AttendoIcons.CalendarMonth, contentDescription = "Pick a date")
                }
            },
        )

        DayStepper(
            onPrevious = viewModel::previousDay,
            onNext = viewModel::nextDay,
            label = state.date.relativeLabel(state.today),
        )

        if (!state.loaded) {
            LoadingPane()
        } else {
            DayContent(
                state = state,
                listState = listState,
                viewModel = viewModel,
                onOpenCourse = onOpenCourse,
                onDialog = openDialog,
            )
        }
    }

    DayDialogHost(
        dialog = dialog,
        dialogInstanceKey = dialogNonce,
        state = state,
        viewModel = viewModel,
        onDismiss = { dialog = null },
    )
}

@Composable
private fun DayContent(
    state: DayReviewUiState,
    listState: LazyListState,
    viewModel: DayReviewViewModel,
    onOpenCourse: (Long) -> Unit,
    onDialog: (DayDialog) -> Unit,
) {
    LazyColumn(
        state = listState,
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 32.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (state.rows.isNotEmpty()) {
            item {
                DaySummaryCard(
                    state = state,
                    onApproveAll = viewModel::approveAll,
                    onMarkAllAbsent = { onDialog(DayDialog.MissedAll) },
                    onCancelAll = { onDialog(DayDialog.CancelAll) },
                )
            }
        }

        items(state.rows, key = { it.key }) { row ->
            SessionCard(
                row = row,
                code = state.codeOf(row.courseId),
                name = state.nameOf(row.courseId),
                isFuture = state.isFuture,
                onOpenCourse = { onOpenCourse(row.courseId) },
                onToggleUnit = { index -> viewModel.toggleUnit(row, index) },
                onApprove = { viewModel.approve(row) },
                onAbsent = { viewModel.markAbsent(row) },
                onCancel = { onDialog(DayDialog.Cancel(row)) },
                onReopen = { viewModel.reopen(row) },
                onDialog = onDialog,
                onDelete = { viewModel.delete(row) },
            )
        }

        if (state.rows.isEmpty()) {
            item {
                GroupedTonalCard {
                    EmptyState(
                        icon = AttendoIcons.CalendarMonth,
                        title = dayReviewEmptyTitle(
                            isTeachingDay = state.isTeachingDay,
                            isAfterTermEnd = state.isAfterTermEnd,
                        ),
                        body = dayReviewEmptyBody(
                            calendar = state.calendar,
                            date = state.date,
                            termEnd = state.termEnd,
                            isTeachingDay = state.isTeachingDay,
                            isAfterTermEnd = state.isAfterTermEnd,
                        ),
                    )
                }
            }
        }

        if (!state.isAfterTermEnd) {
            item {
                OutlinedButton(
                    onClick = { onDialog(DayDialog.AddExtra) },
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp),
                    shape = RoundedCornerShape(10.dp),
                    enabled = state.canAddExtraClass,
                ) {
                    Icon(Icons.Filled.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.size(8.dp))
                    Text("Add an extra class")
                }
            }
        }
    }
}

internal fun dayReviewEmptyTitle(
    isTeachingDay: Boolean,
    isAfterTermEnd: Boolean,
): String = when {
    isAfterTermEnd -> "Term ended"
    isTeachingDay -> "No classes scheduled"
    else -> "Not a teaching day"
}

internal fun dayReviewEmptyBody(
    calendar: AcademicCalendar,
    date: LocalDate,
    termEnd: LocalDate,
    isTeachingDay: Boolean,
    isAfterTermEnd: Boolean,
): String = when {
    isAfterTermEnd ->
        "Term ended on ${termEnd.fullLabel()}. You can't add classes after this date."
    isTeachingDay ->
        "No classes scheduled. You can add an extra class."
    else ->
        "${calendar.notTeachingReason(date)}. No regular classes are scheduled."
}

internal fun allCaughtUpLabel(date: LocalDate, today: LocalDate): String {
    val label = date.relativeLabel(today)
    val cased = if (date == today || date == today.minusDays(1) || date == today.plusDays(1)) {
        label.lowercase()
    } else {
        label
    }
    return "All caught up for $cased"
}

/** Yesterday / tomorrow without a trip through the back stack. */
@Composable
private fun DayStepper(
    onPrevious: () -> Unit,
    onNext: () -> Unit,
    label: String,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 8.dp, vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconButton(onClick = onPrevious) {
            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Previous day")
        }
        Text(
            text = label,
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
            modifier = Modifier.weight(1f),
        )
        IconButton(onClick = onNext) {
            Icon(Icons.AutoMirrored.Filled.ArrowForward, contentDescription = "Next day")
        }
    }
}

/**
 * The day in one line, plus bulk actions and a calm "All caught up" state when 0 pending.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun DaySummaryCard(
    state: DayReviewUiState,
    onApproveAll: () -> Unit,
    onMarkAllAbsent: () -> Unit,
    onCancelAll: () -> Unit,
) {
    val day = state.day
    val haptics = LocalHapticFeedback.current
    val reducedMotion = LocalReducedMotion.current
    val approveAllInteraction = remember { MutableInteractionSource() }
    val summary = when {
        day != null && !day.tally.isEmpty ->
            "${day.tally.unitsAttended} of ${hours(day.tally.unitsHeld)} attended"
        !state.isFuture && state.unitsPending > 0 -> "${hours(state.unitsPending)} to mark"
        else -> "No hours counted"
    }

    GroupedTonalCard {
        Column(Modifier.padding(16.dp)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                MarkSwatch(day?.mark ?: DayMark.NO_CLASS, size = 12.dp)
                Text(
                    text = summary,
                    style = MaterialTheme.typography.titleMedium,
                    modifier = Modifier.weight(1f),
                )
                if (day != null && day.unitsCancelled > 0) {
                    Text(
                        text = "${hours(day.unitsCancelled)} cancelled",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }

            if (state.isFuture) {
                Spacer(Modifier.height(8.dp))
                Text(
                    text = "Upcoming classes. Mark them on the day.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                if (state.unitsPending > 0) {
                    Spacer(Modifier.height(12.dp))
                    Button(
                        onClick = {
                            if (!reducedMotion) {
                                haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                            }
                            onApproveAll()
                        },
                        interactionSource = approveAllInteraction,
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .tactilePressScale(approveAllInteraction),
                    ) {
                        Icon(
                            imageVector = AttendoIcons.DoneAll,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                        )
                        Spacer(Modifier.size(8.dp))
                        Text("Mark all present · ${hours(state.unitsPending)}")
                    }
                    Spacer(Modifier.height(4.dp))
                    FlowRow(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        TextButton(onClick = onMarkAllAbsent) {
                            Text("Miss all", maxLines = 1, softWrap = false)
                        }
                        TextButton(onClick = onCancelAll) {
                            Text("Cancel day", maxLines = 1, softWrap = false)
                        }
                    }
                } else {
                    val nothingCounted = day == null ||
                        day.mark == DayMark.ALL_CANCELLED ||
                        day.tally.isEmpty
                    Spacer(Modifier.height(8.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Filled.CheckCircle,
                            contentDescription = null,
                            tint = if (nothingCounted) {
                                MaterialTheme.colorScheme.onSurfaceVariant
                            } else {
                                bands.fullFg
                            },
                            modifier = Modifier.size(16.dp),
                        )
                        Text(
                            text = allCaughtUpLabel(state.date, state.today),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 2,
                            modifier = Modifier.weight(1f),
                        )
                        if (day?.mark != DayMark.ALL_CANCELLED) {
                            TextButton(
                                onClick = onCancelAll,
                                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
                            ) {
                                Text("Cancel day", maxLines = 1, softWrap = false)
                            }
                        }
                    }
                }
            }
        }
    }
}

/**
 * Decluttered proportional session card:
 * - Left monospace time rail (`09:00` -> `11:00`) with a subtle duration spine.
 * - Clean metadata header + calm status label + `⋯` overflow menu.
 * - One calm segmented primary control (`Present` / `Absent` / `Cancel`) when awaiting review.
 * - Multi-hour sessions (`unitsPlanned > 1`) reveal inline hour-split pills via `"Split"`,
 *   auto-expanded when already partially attended; cancelled sessions keep hour pills
 *   visible and disabled so the student always sees what was cancelled.
 */
@Composable
internal fun SessionCard(
    row: DayRow,
    code: String,
    name: String,
    isFuture: Boolean,
    onOpenCourse: () -> Unit = {},
    onToggleUnit: (Int) -> Unit,
    onApprove: () -> Unit,
    onAbsent: () -> Unit,
    onCancel: () -> Unit,
    onReopen: () -> Unit,
    onDialog: (DayDialog) -> Unit,
    onDelete: () -> Unit,
) {
    val mark = row.mark()
    val stored = (row as? DayRow.Stored)?.session
    val cancelled = stored?.isCancelled == true
    val awaiting = mark == DayMark.AWAITING_REVIEW
    val reducedMotion = LocalReducedMotion.current
    val haptics = LocalHapticFeedback.current
    var menuOpen by remember { mutableStateOf(false) }

    val attendedCount = (0 until row.unitsPlanned).count { row.isUnitAttended(it) }
    val isPartialSelection = row.unitsPlanned > 1 && attendedCount in 1 until row.unitsPlanned
    var splitExpanded by rememberSaveable(row.key) { mutableStateOf(isPartialSelection) }
    val showUnitPills = cancelled || (row.unitsPlanned > 1 && (splitExpanded || isPartialSelection))

    val presentLabel = when {
        isPartialSelection -> "Save $attendedCount of ${row.unitsPlanned}h"
        else -> "Present"
    }

    GroupedTonalCard(
        containerColor = if (cancelled) {
            MaterialTheme.colorScheme.surfaceVariant
        } else {
            MaterialTheme.colorScheme.surface
        },
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 12.dp, end = 12.dp, top = 12.dp, bottom = 12.dp),
        ) {
            // Top block: proportional time rail + 2-row header + metadata/note
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(IntrinsicSize.Min),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                SessionTimeRail(
                    startHour = row.startHour,
                    unitsPlanned = row.unitsPlanned,
                    spineColor = if (cancelled) {
                        MaterialTheme.colorScheme.outlineVariant
                    } else {
                        bands.fgOnSurfaceFor(mark).copy(alpha = 0.55f)
                    },
                )

                Column(modifier = Modifier.weight(1f)) {
                    // Header block: tappable course code + name opens CourseDetailScreen,
                    // kept cleanly separate from overflow menu, Split, unit pills, and action bar.
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.Top,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Column(
                            modifier = Modifier
                                .weight(1f)
                                .clip(RoundedCornerShape(8.dp))
                                .clickable(
                                    role = Role.Button,
                                    onClickLabel = "Open course details for $code",
                                    onClick = onOpenCourse,
                                )
                                .padding(vertical = 2.dp),
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Text(
                                    text = code,
                                    style = CodeRailStyle.copy(fontWeight = FontWeight.SemiBold),
                                    color = MaterialTheme.colorScheme.onSurface,
                                    maxLines = 1,
                                )
                                KindTag(row.kind)
                            }
                            Spacer(Modifier.height(2.dp))
                            // Row 2: full course name spanning available width (up to 3 lines, no clip)
                            Text(
                                text = name,
                                style = MaterialTheme.typography.titleSmall,
                                color = MaterialTheme.colorScheme.onSurface,
                                maxLines = 3,
                            )
                        }
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            StatusPill(mark = mark, label = row.statusLabel())
                            Box {
                                IconButton(
                                    onClick = { menuOpen = true },
                                ) {
                                    Icon(
                                        imageVector = Icons.Filled.MoreVert,
                                        contentDescription = "More actions for $code",
                                    )
                                }
                                SessionMenu(
                                    expanded = menuOpen,
                                    row = row,
                                    cancelled = cancelled,
                                    onDismiss = { menuOpen = false },
                                    onDialog = onDialog,
                                    onReopen = onReopen,
                                    onDelete = onDelete,
                                )
                            }
                        }
                    }

                    Spacer(Modifier.height(4.dp))

                    // Row 3: duration / room / origin + inline Split trigger
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        val meta = listOfNotNull(
                            hours(row.unitsPlanned),
                            row.room,
                            stored?.originLabel(),
                        ).joinToString(" · ")
                        Text(
                            text = meta,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 2,
                            modifier = Modifier.weight(1f),
                        )
                        if (row.unitsPlanned > 1 && !cancelled && !isFuture) {
                            Surface(
                                modifier = Modifier
                                    .minimumInteractiveComponentSize()
                                    .clip(RoundedCornerShape(8.dp))
                                    .semantics {
                                        role = Role.Button
                                        stateDescription = if (splitExpanded) "Expanded" else "Collapsed"
                                    }
                                    .clickable { splitExpanded = !splitExpanded },
                                shape = RoundedCornerShape(8.dp),
                                color = if (splitExpanded) {
                                    MaterialTheme.colorScheme.primaryContainer
                                } else {
                                    MaterialTheme.colorScheme.surfaceVariant
                                },
                                contentColor = if (splitExpanded) {
                                    MaterialTheme.colorScheme.onPrimaryContainer
                                } else {
                                    MaterialTheme.colorScheme.onSurfaceVariant
                                },
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(2.dp),
                                ) {
                                    Text(
                                        text = "Split",
                                        style = MaterialTheme.typography.labelMedium,
                                    )
                                    Icon(
                                        imageVector = if (splitExpanded) {
                                            Icons.Filled.KeyboardArrowUp
                                        } else {
                                            Icons.Filled.KeyboardArrowDown
                                        },
                                        contentDescription = null,
                                        modifier = Modifier.size(16.dp),
                                    )
                                }
                            }
                        }
                    }

                    stored?.note?.takeIf { it.isNotBlank() }?.let { note ->
                        Spacer(Modifier.height(6.dp))
                        Text(
                            text = note,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }

            // Progressive hour-split pills (always visible as recessed pills when cancelled)
            AnimatedVisibility(
                visible = showUnitPills,
                enter = if (reducedMotion) {
                    fadeIn(snap())
                } else {
                    expandVertically(tween(180, easing = FastOutSlowInEasing)) + fadeIn(tween(180))
                },
                exit = if (reducedMotion) {
                    fadeOut(snap())
                } else {
                    shrinkVertically(tween(150, easing = FastOutSlowInEasing)) + fadeOut(tween(140))
                },
            ) {
                Column {
                    Spacer(Modifier.height(10.dp))
                    UnitToggles(
                        labels = row.unitLabels,
                        isAttended = { index -> row.isUnitAttended(index) },
                        onToggle = onToggleUnit,
                        enabled = !cancelled && !isFuture,
                        disabledContainerColor = if (cancelled) {
                            MaterialTheme.colorScheme.surface
                        } else {
                            MaterialTheme.colorScheme.surfaceVariant
                        },
                    )
                }
            }

            // Full-width bottom control bar — spans full card width so labels never truncate.
            // Future days display their single upcoming-day notice inside DaySummaryCard above.
            if (!isFuture) {
                Spacer(Modifier.height(10.dp))
                when {
                    cancelled -> {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.End,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            TextButton(onClick = onReopen) {
                                Text("Reopen", maxLines = 1, softWrap = false)
                            }
                        }
                    }

                    awaiting -> {
                        SegmentedSessionBar(
                            presentLabel = presentLabel,
                            onPresent = {
                                if (!reducedMotion) {
                                    haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                                }
                                onApprove()
                            },
                            onAbsent = {
                                if (!reducedMotion) {
                                    haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                }
                                onAbsent()
                            },
                            onCancel = onCancel,
                        )
                    }

                    else -> {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.End,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            TextButton(onClick = onReopen) {
                                Text("Unmark", maxLines = 1, softWrap = false)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SessionTimeRail(
    startHour: Int,
    unitsPlanned: Int,
    spineColor: Color,
) {
    val endHour = startHour + unitsPlanned
    Column(
        modifier = Modifier
            .widthIn(min = 52.dp)
            .fillMaxHeight()
            .padding(vertical = 2.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            text = hourLabel(startHour),
            style = CodeRailStyle,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            softWrap = false,
        )
        Box(
            modifier = Modifier
                .weight(1f)
                .padding(vertical = 4.dp)
                .width(2.dp)
                .clip(RoundedCornerShape(1.dp))
                .background(spineColor),
        )
        Text(
            text = hourLabel(endHour),
            style = CodeRailStyle,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            softWrap = false,
        )
    }
}

@Composable
private fun StatusPill(
    mark: DayMark,
    label: String,
) {
    val (bg, fg) = if (mark == DayMark.AWAITING_REVIEW) {
        MaterialTheme.colorScheme.surfaceVariant to MaterialTheme.colorScheme.onSurfaceVariant
    } else {
        bands.containerFor(mark) to bands.contentFor(mark)
    }
    Surface(
        shape = RoundedCornerShape(8.dp),
        color = bg,
        contentColor = fg,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall.copy(
                fontWeight = FontWeight.SemiBold,
                fontFeatureSettings = "tnum",
            ),
            maxLines = 2,
            textAlign = TextAlign.Center,
            modifier = Modifier
                .widthIn(max = 112.dp)
                .padding(horizontal = 8.dp, vertical = 3.dp),
        )
    }
}

/**
 * Single calm segmented primary control (`Present` / `Absent` / `Cancel`) inside a recessed
 * `surfaceVariant` trough with `>= 44dp` touch targets and `0.97x` tactile press scale.
 */
@Composable
private fun SegmentedSessionBar(
    presentLabel: String,
    onPresent: () -> Unit,
    onAbsent: () -> Unit,
    onCancel: () -> Unit,
) {
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(10.dp),
        color = MaterialTheme.colorScheme.surfaceVariant,
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(4.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            SegmentedActionButton(
                label = presentLabel,
                containerColor = MaterialTheme.colorScheme.primary,
                contentColor = MaterialTheme.colorScheme.onPrimary,
                onClick = onPresent,
                modifier = Modifier.weight(1.1f),
            )
            SegmentedActionButton(
                label = "Absent",
                containerColor = MaterialTheme.colorScheme.surface,
                contentColor = MaterialTheme.colorScheme.onSurface,
                onClick = onAbsent,
                modifier = Modifier.weight(1f),
            )
            SegmentedActionButton(
                label = "Cancel",
                containerColor = Color.Transparent,
                contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                onClick = onCancel,
                modifier = Modifier.weight(1f),
            )
        }
    }
}

@Composable
private fun SegmentedActionButton(
    label: String,
    containerColor: Color,
    contentColor: Color,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val interactionSource = remember { MutableInteractionSource() }
    Surface(
        modifier = modifier
            .heightIn(min = 48.dp)
            .tactilePressScale(interactionSource)
            .clip(RoundedCornerShape(8.dp))
            .clickable(
                interactionSource = interactionSource,
                indication = null,
                role = Role.Button,
                onClick = onClick,
            ),
        shape = RoundedCornerShape(8.dp),
        color = containerColor,
        contentColor = contentColor,
    ) {
        Box(
            modifier = Modifier.padding(horizontal = 6.dp, vertical = 10.dp),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
                textAlign = TextAlign.Center,
                maxLines = 2,
            )
        }
    }
}

@Composable
private fun SessionMenu(
    expanded: Boolean,
    row: DayRow,
    cancelled: Boolean,
    onDismiss: () -> Unit,
    onDialog: (DayDialog) -> Unit,
    onReopen: () -> Unit,
    onDelete: () -> Unit,
) {
    val isAdhoc = (row as? DayRow.Stored)?.session?.patternId == null

    DropdownMenu(expanded = expanded, onDismissRequest = onDismiss) {
        if (!cancelled) {
            MenuItem("Cancel this class", onDismiss) { onDialog(DayDialog.Cancel(row)) }
        } else {
            MenuItem("Reopen", onDismiss, onReopen)
        }
        MenuItem("Change length", onDismiss) { onDialog(DayDialog.Resize(row)) }
        MenuItem("Move to another hour", onDismiss) { onDialog(DayDialog.Move(row)) }
        MenuItem("Move to another day", onDismiss) { onDialog(DayDialog.Reschedule(row)) }
        MenuItem("Note", onDismiss) { onDialog(DayDialog.Note(row)) }
        if (isAdhoc) {
            MenuItem("Delete", onDismiss, onDelete)
        }
    }
}

@Composable
private fun MenuItem(
    label: String,
    onDismiss: () -> Unit,
    action: () -> Unit,
) {
    DropdownMenuItem(
        text = { Text(label) },
        onClick = {
            onDismiss()
            action()
        },
    )
}

// ---- dialogs ---------------------------------------------------------------

internal sealed interface DayDialog {
    data object PickDate : DayDialog
    data object AddExtra : DayDialog
    data object CancelAll : DayDialog
    data object MissedAll : DayDialog
    data class Cancel(val row: DayRow) : DayDialog
    data class Resize(val row: DayRow) : DayDialog
    data class Move(val row: DayRow) : DayDialog
    data class Reschedule(val row: DayRow) : DayDialog
    data class Note(val row: DayRow) : DayDialog
}

@Composable
private fun DayDialogHost(
    dialog: DayDialog?,
    dialogInstanceKey: Int,
    state: DayReviewUiState,
    viewModel: DayReviewViewModel,
    onDismiss: () -> Unit,
) {
    when (dialog) {
        null -> Unit

        DayDialog.PickDate -> AttendoDatePickerDialog(
            initial = state.date,
            onPick = viewModel::goTo,
            onDismiss = onDismiss,
        )

        DayDialog.CancelAll -> CancelReasonDialog(
            instanceKey = dialogInstanceKey,
            title = "Cancel all classes?",
            body = "Cancel all ${classes(state.rows.size)} on ${state.date.shortLabel()}, " +
                "including marked classes. They won't count toward attendance.",
            dismissLabel = "Keep classes",
            confirmOtherLabel = "Cancel classes",
            onPick = { reason, note ->
                viewModel.cancelAll(reason, note)
                onDismiss()
            },
            onDismiss = onDismiss,
        )

        DayDialog.MissedAll -> AlertDialog(
            onDismissRequest = onDismiss,
            containerColor = MaterialTheme.colorScheme.surface,
            title = { Text("Mark all as missed?") },
            text = {
                Text(
                    text = "Mark the remaining ${hours(state.unitsPending)} on ${state.date.shortLabel()} " +
                        "as missed. They count as held and lower your attendance.\n\n" +
                        "Already marked classes stay unchanged.",
                    style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    viewModel.markAllAbsent()
                    onDismiss()
                }) {
                    Text("Mark all missed")
                }
            },
            dismissButton = {
                TextButton(onClick = onDismiss) { Text("Cancel") }
            },
        )

        is DayDialog.Cancel -> CancelReasonDialog(
            instanceKey = dialogInstanceKey,
            title = "Cancel this class",
            body = "Cancelled classes don't affect your percentage.",
            dismissLabel = "Keep class",
            confirmOtherLabel = "Cancel class",
            onPick = { reason, note ->
                viewModel.cancel(dialog.row, reason, note)
                onDismiss()
            },
            onDismiss = onDismiss,
        )

        is DayDialog.Resize -> ResizeDialog(
            row = dialog.row,
            onPick = { units ->
                viewModel.resize(dialog.row, units)
                onDismiss()
            },
            onDismiss = onDismiss,
        )

        is DayDialog.Move -> MoveHourDialog(
            row = dialog.row,
            onPick = { hour ->
                viewModel.moveSlot(dialog.row, hour)
                onDismiss()
            },
            onDismiss = onDismiss,
        )

        is DayDialog.Reschedule -> RescheduleDialog(
            row = dialog.row,
            from = state.date,
            calendar = state.calendar,
            onConfirm = { newDate, hour, units ->
                viewModel.reschedule(dialog.row, newDate, hour, units)
                onDismiss()
            },
            onDismiss = onDismiss,
        )

        is DayDialog.Note -> NoteDialog(
            initial = (dialog.row as? DayRow.Stored)?.session?.note.orEmpty(),
            onConfirm = { note ->
                viewModel.setNote(dialog.row, note)
                onDismiss()
            },
            onDismiss = onDismiss,
        )

        DayDialog.AddExtra -> AddExtraDialog(
            courses = state.addableCourses,
            onConfirm = { courseId, hour, units, kind, room ->
                viewModel.addExtraClass(courseId, hour, units, kind, room)
                onDismiss()
            },
            onDismiss = onDismiss,
        )
    }
}

@Composable
private fun CancelReasonDialog(
    instanceKey: Int,
    title: String,
    body: String,
    dismissLabel: String,
    confirmOtherLabel: String,
    onPick: (CancellationReason, String?) -> Unit,
    onDismiss: () -> Unit,
) {
    var otherSelected by rememberSaveable(instanceKey) { mutableStateOf(false) }
    var otherNote by rememberSaveable(instanceKey) { mutableStateOf("") }

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = MaterialTheme.colorScheme.surface,
        title = { Text(title) },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = body,
                    style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(4.dp))
                listOf(
                    CancellationReason.FACULTY_CANCELLED to "Faculty cancelled it",
                    CancellationReason.HOLIDAY to "Holiday",
                    CancellationReason.OTHER to "Something else",
                ).forEach { (reason, label) ->
                    val selected = reason == CancellationReason.OTHER && otherSelected
                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .clickable(role = Role.Button) {
                                if (reason == CancellationReason.OTHER) {
                                    otherSelected = true
                                } else {
                                    onPick(reason, null)
                                }
                            },
                        shape = RoundedCornerShape(10.dp),
                        color = if (selected) {
                            MaterialTheme.colorScheme.primaryContainer
                        } else {
                            MaterialTheme.colorScheme.surfaceVariant
                        },
                        contentColor = if (selected) {
                            MaterialTheme.colorScheme.onPrimaryContainer
                        } else {
                            MaterialTheme.colorScheme.onSurface
                        },
                    ) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            contentAlignment = Alignment.CenterStart,
                        ) {
                            Text(
                                text = label,
                                style = MaterialTheme.typography.labelLarge.copy(
                                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                                ),
                            )
                        }
                    }
                }
                if (otherSelected) {
                    Spacer(Modifier.height(2.dp))
                    OutlinedTextField(
                        value = otherNote,
                        onValueChange = { otherNote = it },
                        label = { Text("Reason (optional)") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        },
        confirmButton = {
            if (otherSelected) {
                Button(
                    onClick = { onPick(CancellationReason.OTHER, otherNote) },
                    shape = RoundedCornerShape(10.dp),
                ) {
                    Text(confirmOtherLabel)
                }
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(dismissLabel)
            }
        },
    )
}

@Composable
private fun ResizeDialog(
    row: DayRow,
    onPick: (Int) -> Unit,
    onDismiss: () -> Unit,
) {
    var units by rememberSaveable { mutableStateOf(row.unitsPlanned) }
    val options = (1..TimeGrid.MAX_UNITS_PER_SESSION).filter { TimeGrid.fits(row.startHour, it) }

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = MaterialTheme.colorScheme.surface,
        title = { Text("Class length") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                ChipChoice(
                    options = options,
                    selected = units,
                    label = { hours(it) },
                    onSelect = { units = it },
                )
                Spacer(Modifier.height(12.dp))
                Text(
                    text = TimeGrid.rangeLabel(row.startHour, units),
                    style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        },
        confirmButton = {
            TextButton(onClick = { onPick(units) }) { Text("Save") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

@Composable
private fun MoveHourDialog(
    row: DayRow,
    onPick: (Int) -> Unit,
    onDismiss: () -> Unit,
) {
    val validStarts = TimeGrid.validStartHours(row.unitsPlanned)
    var hour by rememberSaveable {
        mutableStateOf(
            if (row.startHour in validStarts) row.startHour else validStarts.lastOrNull() ?: TimeGrid.FIRST_START_HOUR,
        )
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = MaterialTheme.colorScheme.surface,
        title = { Text("Move to another hour") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                ChipChoice(
                    options = validStarts,
                    selected = hour,
                    label = { TimeGrid.rangeLabel(it, row.unitsPlanned) },
                    onSelect = { hour = it },
                )
                Spacer(Modifier.height(12.dp))
                Text(
                    text = TimeGrid.rangeLabel(hour, row.unitsPlanned),
                    style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        },
        confirmButton = {
            TextButton(
                onClick = { onPick(hour) },
                enabled = TimeGrid.fits(hour, row.unitsPlanned),
            ) {
                Text("Move")
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

@Composable
private fun RescheduleDialog(
    row: DayRow,
    from: LocalDate,
    calendar: AcademicCalendar,
    onConfirm: (LocalDate, Int, Int) -> Unit,
    onDismiss: () -> Unit,
) {
    var newDate by rememberSaveable { mutableStateOf(from.plusDays(1)) }
    var hour by rememberSaveable { mutableStateOf(row.startHour) }
    var units by rememberSaveable { mutableStateOf(row.unitsPlanned) }
    var pickingDate by remember { mutableStateOf(false) }

    if (pickingDate) {
        AttendoDatePickerDialog(
            initial = newDate,
            onPick = { newDate = it },
            onDismiss = { pickingDate = false },
            earliest = calendar.termStart,
            latest = calendar.termEnd,
        )
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = MaterialTheme.colorScheme.surface,
        title = { Text("Move to another day") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                OutlinedButton(
                    onClick = { pickingDate = true },
                    shape = RoundedCornerShape(10.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp),
                ) {
                    Icon(AttendoIcons.CalendarMonth, contentDescription = null)
                    Spacer(Modifier.size(8.dp))
                    Text(
                        text = newDate.longLabel(),
                        style = MaterialTheme.typography.labelLarge.copy(fontFeatureSettings = "tnum"),
                    )
                }
                val validStarts = TimeGrid.validStartHours(units)
                Spacer(Modifier.height(12.dp))
                Text(
                    text = "Starts at · ${TimeGrid.rangeLabel(hour, units)}",
                    style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"),
                )
                ChipChoice(
                    options = validStarts,
                    selected = hour,
                    label = { TimeGrid.rangeLabel(it, units) },
                    onSelect = { hour = it },
                )
                Spacer(Modifier.height(12.dp))
                Text("Length", style = MaterialTheme.typography.labelMedium)
                ChipChoice(
                    options = (1..TimeGrid.MAX_UNITS_PER_SESSION).toList(),
                    selected = units,
                    label = { hours(it) },
                    onSelect = { nextUnits ->
                        units = nextUnits
                        val nextValid = TimeGrid.validStartHours(nextUnits)
                        if (hour !in nextValid && nextValid.isNotEmpty()) {
                            hour = nextValid.last()
                        }
                    },
                )
                Spacer(Modifier.height(12.dp))
                Text(
                    text = "The original class stays in your history as Moved.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        },
        confirmButton = {
            TextButton(
                onClick = { onConfirm(newDate, hour, units) },
                enabled = TimeGrid.fits(hour, units) && newDate != from,
            ) {
                Text("Move")
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

@Composable
private fun NoteDialog(
    initial: String,
    onConfirm: (String?) -> Unit,
    onDismiss: () -> Unit,
) {
    var text by rememberSaveable { mutableStateOf(initial) }

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = MaterialTheme.colorScheme.surface,
        title = { Text("Note") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                OutlinedTextField(
                    value = text,
                    onValueChange = { text = it },
                    label = { Text("Class note") },
                    singleLine = false,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = {
            TextButton(onClick = { onConfirm(text.ifBlank { null }) }) { Text("Save") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

@Composable
private fun AddExtraDialog(
    courses: List<Course>,
    onConfirm: (Long, Int, Int, SessionKind, String?) -> Unit,
    onDismiss: () -> Unit,
) {
    var courseId by rememberSaveable { mutableStateOf(courses.firstOrNull()?.id ?: 0L) }
    var hour by rememberSaveable { mutableStateOf(TimeGrid.FIRST_START_HOUR) }
    var units by rememberSaveable { mutableStateOf(1) }
    var kind by rememberSaveable { mutableStateOf(SessionKind.LECTURE) }
    var room by rememberSaveable { mutableStateOf("") }

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = MaterialTheme.colorScheme.surface,
        title = { Text("Add an extra class") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text("Course", style = MaterialTheme.typography.labelMedium)
                ChipChoice(
                    options = courses,
                    selected = courses.firstOrNull { it.id == courseId },
                    label = { it.code },
                    onSelect = { courseId = it.id },
                )
                val validStarts = TimeGrid.validStartHours(units)
                Spacer(Modifier.height(12.dp))
                Text(
                    text = "Starts at · ${TimeGrid.rangeLabel(hour, units)}",
                    style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"),
                )
                ChipChoice(
                    options = validStarts,
                    selected = hour,
                    label = { TimeGrid.rangeLabel(it, units) },
                    onSelect = { hour = it },
                )
                Spacer(Modifier.height(12.dp))
                Text("Length", style = MaterialTheme.typography.labelMedium)
                ChipChoice(
                    options = (1..TimeGrid.MAX_UNITS_PER_SESSION).toList(),
                    selected = units,
                    label = { hours(it) },
                    onSelect = { nextUnits ->
                        units = nextUnits
                        val nextValid = TimeGrid.validStartHours(nextUnits)
                        if (hour !in nextValid && nextValid.isNotEmpty()) {
                            hour = nextValid.last()
                        }
                    },
                )
                Spacer(Modifier.height(12.dp))
                Text("Kind", style = MaterialTheme.typography.labelMedium)
                ChipChoice(
                    options = SessionKind.entries.toList(),
                    selected = kind,
                    label = { it.label() },
                    onSelect = { kind = it },
                )
                Spacer(Modifier.height(12.dp))
                OutlinedTextField(
                    value = room,
                    onValueChange = { room = it },
                    label = { Text("Room (optional)") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = {
            TextButton(
                onClick = { onConfirm(courseId, hour, units, kind, room) },
                enabled = courseId != 0L && TimeGrid.fits(hour, units),
            ) {
                Text("Add")
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}
