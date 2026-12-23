package com.attendo.ui.attendance

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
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
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.attendo.core.backup.AttendanceCsv
import com.attendo.core.engine.CourseStats
import com.attendo.core.engine.DayMark
import com.attendo.core.engine.DayPlan
import com.attendo.core.engine.TermTargetAdvice
import com.attendo.core.engine.TermTargetStatus
import com.attendo.core.model.CancellationReason
import com.attendo.core.model.Semester
import com.attendo.data.TimetableMigrationNotice
import com.attendo.data.update.UpdateState
import com.attendo.ui.AttendoIcons
import com.attendo.ui.components.AttendanceBar
import com.attendo.ui.components.AttendoPrimaryButton
import com.attendo.ui.components.AttendoSecondaryButton
import com.attendo.ui.components.AttendoTopBar
import com.attendo.ui.components.EmptyState
import com.attendo.ui.components.GroupedTonalCard
import com.attendo.ui.components.InternalRowDivider
import com.attendo.ui.components.KindTag
import com.attendo.ui.components.LoadingPane
import com.attendo.ui.components.MarkSwatch
import com.attendo.ui.components.PercentHeadline
import com.attendo.ui.components.SectionLabel
import com.attendo.ui.components.TargetAdviceLine
import com.attendo.ui.components.TermMarginPill
import com.attendo.ui.components.TonalAlertBanner
import com.attendo.ui.components.UpdateCard
import com.attendo.ui.components.tactilePressScale
import com.attendo.ui.compactLabel
import com.attendo.ui.days
import com.attendo.ui.display
import com.attendo.ui.fullLabel
import com.attendo.ui.hours
import com.attendo.ui.originLabel
import com.attendo.ui.shortLabel
import com.attendo.ui.theme.CodeRailStyle
import com.attendo.ui.theme.LocalReducedMotion
import com.attendo.ui.theme.NumericStyle
import com.attendo.ui.theme.bands
import java.time.LocalDate

/**
 * The Attendance tab: where you stand, what still needs marking, and today in one tap.
 *
 * Uses grouped tonal surfaces on Warm Paper / Obsidian Ink with Monochrome Ink
 * interactive chrome, an optical right-edge percentage spine across Courses, a single-line
 * post-term CSV strip, and a collapsed post-term history row so Courses rises above the fold.
 */
@Composable
fun DashboardScreen(
    onOpenDay: (LocalDate) -> Unit,
    onOpenCourse: (Long) -> Unit,
    onOpenCourses: () -> Unit,
    onOpenSettings: () -> Unit,
    onSeed: () -> Unit,
    viewModel: DashboardViewModel = viewModel(factory = DashboardViewModel.Factory),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val updateState by viewModel.updateState.collectAsStateWithLifecycle()
    val timetableNotice by viewModel.timetableMigrationNotice.collectAsStateWithLifecycle()
    val csvExportState by viewModel.csvExportState.collectAsStateWithLifecycle()
    var dialog by remember { mutableStateOf<DashboardDialog?>(null) }
    val listState = rememberLazyListState()
    val scrolled by remember {
        derivedStateOf {
            listState.firstVisibleItemIndex > 0 || listState.firstVisibleItemScrollOffset > 0
        }
    }

    val saveCsv = rememberLauncherForActivityResult(
        ActivityResultContracts.CreateDocument(AttendanceCsv.MIME_TYPE),
    ) { target -> if (target != null) viewModel.exportCsv(target) }

    val launchCsvExport = {
        saveCsv.launch(viewModel.suggestedCsvFileName())
    }

    val topBarSubtitle = remember(state.today, state.semester, state.settings.section) {
        dashboardTopBarSubtitle(
            today = state.today,
            semester = state.semester,
            section = state.settings.section,
        )
    }

    Column(Modifier.fillMaxSize()) {
        AttendoTopBar(
            title = state.settings.greeting,
            subtitle = topBarSubtitle,
            showDivider = scrolled,
            actions = {
                IconButton(onClick = onOpenCourses) {
                    Icon(AttendoIcons.School, contentDescription = "Courses")
                }
                IconButton(onClick = onOpenSettings) {
                    Icon(Icons.Filled.Settings, contentDescription = "Settings")
                }
            },
        )

        if (updateState !is UpdateState.Idle) {
            UpdateCard(
                state = updateState,
                onDownload = viewModel::downloadUpdate,
                onCancelDownload = viewModel::cancelUpdateDownload,
                onInstall = viewModel::installUpdate,
                onDismiss = viewModel::dismissUpdate,
                modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 4.dp),
            )
        }

        timetableNotice?.let { notice ->
            TimetableMigrationBanner(
                notice = notice,
                onDismiss = viewModel::dismissTimetableMigrationNotice,
                modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 4.dp),
            )
        }

        when {
            !state.loaded -> LoadingPane()

            !state.anyCourses -> EmptyState(
                icon = AttendoIcons.School,
                title = "No courses yet",
                body = "Seed them from the faculty timetable. Pick your section and your " +
                    "lab batch, or add them one at a time.",
                action = {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        AttendoPrimaryButton(onClick = onSeed) { Text("Seed from timetable") }
                        AttendoSecondaryButton(onClick = onOpenCourses) { Text("Add by hand") }
                    }
                },
            )

            else -> DashboardContent(
                state = state,
                listState = listState,
                onApproveToday = viewModel::approveToday,
                onOpenDay = onOpenDay,
                onOpenCourse = onOpenCourse,
                onExportCsv = launchCsvExport,
                onMarkBacklogAbsent = {
                    dialog = DashboardDialog.MissedBacklog(
                        dates = state.backlog,
                    )
                },
                onOpenBulkCancel = {
                    dialog = DashboardDialog.CancelBacklog(
                        dates = state.backlog,
                    )
                },
            )
        }
    }

    DashboardDialogHost(
        dialog = dialog,
        today = state.today,
        onDismiss = { dialog = null },
        onMarkBacklogAbsent = viewModel::markBacklogAbsent,
        onCancelBacklog = viewModel::cancelBacklog,
    )

    if (dialog == null && csvExportState is DashboardCsvExportState.Idle && state.showPostTermCsvDialog) {
        PostTermCsvExportDialog(
            semesterLabel = state.semester?.label,
            termEnd = state.termEnd,
            onExportCsv = {
                viewModel.dismissPostTermCsvPrompt()
                launchCsvExport()
            },
            onDismiss = viewModel::dismissPostTermCsvPrompt,
        )
    }

    when (val exportState = csvExportState) {
        DashboardCsvExportState.Idle -> Unit

        DashboardCsvExportState.Exporting -> AlertDialog(
            onDismissRequest = {},
            containerColor = MaterialTheme.colorScheme.surface,
            text = {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator(Modifier.size(20.dp))
                    Spacer(Modifier.width(12.dp))
                    Text(
                        text = "Writing the spreadsheet…",
                        style = MaterialTheme.typography.bodyMedium,
                    )
                }
            },
            confirmButton = {},
        )

        is DashboardCsvExportState.Notice -> AlertDialog(
            onDismissRequest = viewModel::dismissCsvNotice,
            containerColor = MaterialTheme.colorScheme.surface,
            title = { Text(if (exportState.ok) "Done" else "That did not work") },
            text = {
                Text(
                    text = exportState.message,
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                )
            },
            confirmButton = {
                TextButton(onClick = viewModel::dismissCsvNotice) { Text("OK") }
            },
        )
    }
}

internal fun semesterContextLabel(
    semester: Semester?,
    section: String?,
): String? {
    val cleanSection = section?.trim()?.takeIf { it.isNotEmpty() }
    val cleanSemester = semester?.let { "${it.type.label} ${it.academicYear}" }
    return when {
        cleanSemester != null && cleanSection != null -> "$cleanSemester · $cleanSection"
        cleanSection != null -> cleanSection
        cleanSemester != null -> cleanSemester
        else -> null
    }
}

internal fun dashboardTopBarSubtitle(
    today: LocalDate,
    semester: Semester?,
    section: String?,
): String {
    val context = semesterContextLabel(semester, section)
    return if (context != null) "${today.compactLabel()} · $context" else today.compactLabel()
}

internal fun overallPostTermSummary(
    termEnd: LocalDate,
    advice: TermTargetAdvice,
): String = if (advice.status == TermTargetStatus.NO_TARGET) {
    "Ended ${termEnd.fullLabel()} · no target"
} else {
    "Ended ${termEnd.fullLabel()} · ${advice.advice.target.format(2)}% target"
}

/** Which backlog dialog is open on the dashboard. */
private sealed interface DashboardDialog {
    data class MissedBacklog(val dates: List<LocalDate>) : DashboardDialog
    data class CancelBacklog(val dates: List<LocalDate>) : DashboardDialog
}

@Composable
private fun DashboardDialogHost(
    dialog: DashboardDialog?,
    today: LocalDate,
    onDismiss: () -> Unit,
    onMarkBacklogAbsent: () -> Unit,
    onCancelBacklog: (CancellationReason) -> Unit,
) {
    when (dialog) {
        null -> Unit

        is DashboardDialog.MissedBacklog -> AlertDialog(
            onDismissRequest = onDismiss,
            containerColor = MaterialTheme.colorScheme.surface,
            title = { Text("Miss all of them?") },
            text = {
                Text(
                    text = "Every unmarked class ${backlogRangeDialogPhrase(dialog.dates, today)} " +
                        "will be recorded as missed. They still count as held, so they lower " +
                        "your attendance.\n\n" +
                        "Classes you have already marked are left alone.",
                    style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    onMarkBacklogAbsent()
                    onDismiss()
                }) {
                    Text("I missed all of them")
                }
            },
            dismissButton = {
                TextButton(onClick = onDismiss) { Text("Cancel") }
            },
        )

        is DashboardDialog.CancelBacklog -> CancelReasonDialog(
            body = "Every unmarked class ${backlogRangeDialogPhrase(dialog.dates, today)} " +
                "stops counting, on both sides of the fraction.\n\n" +
                "Classes you have already marked are left alone.",
            onPick = { reason ->
                onCancelBacklog(reason)
                onDismiss()
            },
            onDismiss = onDismiss,
        )
    }
}

@Composable
private fun CancelReasonDialog(
    body: String,
    onPick: (CancellationReason) -> Unit,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = MaterialTheme.colorScheme.surface,
        title = { Text("Cancel every unmarked class?") },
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
                    CancellationReason.FACULTY_CANCELLED to "Faculty cancelled them",
                    CancellationReason.HOLIDAY to "Holiday",
                    CancellationReason.OTHER to "Something else",
                ).forEach { (reason, label) ->
                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .clickable(role = Role.Button) { onPick(reason) },
                        shape = RoundedCornerShape(10.dp),
                        color = MaterialTheme.colorScheme.surfaceVariant,
                        contentColor = MaterialTheme.colorScheme.onSurface,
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
                                    fontWeight = FontWeight.Medium,
                                ),
                            )
                        }
                    }
                }
            }
        },
        confirmButton = {},
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("Cancel") }
        },
    )
}

@Composable
private fun PostTermCsvExportDialog(
    semesterLabel: String?,
    termEnd: LocalDate,
    onExportCsv: () -> Unit,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = {},
        containerColor = MaterialTheme.colorScheme.surface,
        properties = DialogProperties(dismissOnClickOutside = false),
        title = { Text(POST_TERM_CSV_DIALOG_TITLE) },
        text = {
            Text(
                text = postTermCsvDialogBody(semesterLabel, termEnd),
                style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                modifier = Modifier.verticalScroll(rememberScrollState()),
            )
        },
        confirmButton = {
            TextButton(onClick = onExportCsv) {
                Text(POST_TERM_CSV_DIALOG_EXPORT)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(POST_TERM_CSV_DIALOG_DISMISS)
            }
        },
    )
}

/**
 * Dedicated full-width calm tonal strip for post-term CSV export.
 * Crisp single-line (`maxLines = 1`, `softWrap = false`) on a quiet tonal surface.
 */
@Composable
private fun PostTermCsvStrip(
    onExportCsv: () -> Unit,
) {
    val interactionSource = remember { MutableInteractionSource() }
    GroupedTonalCard(
        modifier = Modifier.tactilePressScale(interactionSource),
        containerColor = MaterialTheme.colorScheme.surface,
        contentColor = MaterialTheme.colorScheme.onSurface,
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp)
                .clickable(
                    interactionSource = interactionSource,
                    indication = null,
                    role = Role.Button,
                    onClick = onExportCsv,
                )
                .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = POST_TERM_CSV_ACTION_LABEL,
                style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 2,
                modifier = Modifier.weight(1f),
            )
            Icon(
                imageVector = Icons.AutoMirrored.Filled.ArrowForward,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(18.dp),
            )
        }
    }
}

@Composable
internal fun DashboardContent(
    state: DashboardUiState,
    listState: LazyListState,
    onApproveToday: () -> Unit,
    onOpenDay: (LocalDate) -> Unit,
    onOpenCourse: (Long) -> Unit,
    onExportCsv: () -> Unit,
    onMarkBacklogAbsent: () -> Unit,
    onOpenBulkCancel: () -> Unit,
) {
    val overall = state.overall ?: return
    val collapsePostTermToday = state.today.isAfter(state.termEnd) && state.backlog.isEmpty()

    LazyColumn(
        state = listState,
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(
            start = 16.dp,
            end = 16.dp,
            top = 8.dp,
            bottom = 32.dp,
        ),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        // 1. Overall Ledger Card
        item {
            GroupedTonalCard {
                Column(Modifier.padding(16.dp)) {
                    PercentHeadline(
                        percent = overall.percent,
                        tally = overall.tally,
                        target = state.settings.overallTarget,
                        label = "Overall",
                        marginPill = state.overallTermAdvice?.let { advice ->
                            { TermMarginPill(advice) }
                        },
                    )
                    Spacer(Modifier.height(10.dp))
                    val overallAdvice = state.overallTermAdvice
                    when {
                        overallAdvice != null && overallAdvice.termEnded -> Text(
                            text = overallPostTermSummary(state.termEnd, overallAdvice),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        overallAdvice != null -> TargetAdviceLine(overallAdvice)
                        else -> TargetAdviceLine(overall.target)
                    }
                    state.scopeLabel?.let { scope ->
                        Spacer(Modifier.height(6.dp))
                        Text(
                            text = scope,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }

        // 2. Calm single-line post-term CSV strip (only when today > termEnd & tracked attendance)
        if (state.showPostTermCsvAction) {
            item {
                PostTermCsvStrip(onExportCsv = onExportCsv)
            }
        }

        // 3. Backlog Card (only when unmarked backlog days exist)
        if (state.backlog.isNotEmpty()) {
            item {
                BacklogCard(
                    dates = state.backlog,
                    today = state.today,
                    onOpen = { backlogReviewTarget(state.backlog)?.let(onOpenDay) },
                    onMarkAllAbsent = onMarkBacklogAbsent,
                    onOpenBulkCancel = onOpenBulkCancel,
                )
            }
        }

        // 4. Today — collapses into a quiet 1-line post-term history row when term ended & backlog is empty
        item {
            if (collapsePostTermToday) {
                PostTermTodayStrip(
                    onBrowsePastDays = { onOpenDay(state.termEnd) },
                )
            } else {
                TodayCard(
                    state = state,
                    onApproveToday = onApproveToday,
                    onOpenDay = { onOpenDay(state.today) },
                )
            }
        }

        // 5. Courses grouped surface with optical right-edge percentage spine
        item {
            SectionLabel(
                text = "Courses",
                modifier = Modifier.padding(top = 4.dp, start = 4.dp),
            )
        }

        item {
            GroupedTonalCard {
                overall.perCourse.forEachIndexed { index, stats ->
                    if (index > 0) {
                        InternalRowDivider(insetStart = 16.dp, insetEnd = 16.dp)
                    }
                    CourseStatsRow(
                        stats = stats,
                        termAdvice = state.courseTermAdvice[stats.course.id],
                        onClick = { onOpenCourse(stats.course.id) },
                    )
                }
            }
        }
    }
}

/**
 * Compact 1-line tonal row shown after `termEnd` when backlog is clear,
 * letting the Courses ledger rise immediately above the fold on mobile.
 */
@Composable
private fun PostTermTodayStrip(
    onBrowsePastDays: () -> Unit,
) {
    val interactionSource = remember { MutableInteractionSource() }
    GroupedTonalCard(modifier = Modifier.tactilePressScale(interactionSource)) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp)
                .clickable(
                    interactionSource = interactionSource,
                    indication = null,
                    role = Role.Button,
                    onClick = onBrowsePastDays,
                )
                .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = "Browse past days",
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 2,
                modifier = Modifier.weight(1f),
            )
            Icon(
                imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(18.dp),
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun BacklogCard(
    dates: List<LocalDate>,
    today: LocalDate,
    onOpen: () -> Unit,
    onMarkAllAbsent: () -> Unit,
    onOpenBulkCancel: () -> Unit,
) {
    val reviewInteraction = remember { MutableInteractionSource() }
    GroupedTonalCard(
        containerColor = bands.pending,
        contentColor = bands.onPending,
    ) {
        Column(Modifier.padding(16.dp)) {
            Text(
                text = "${days(dates.size)} awaiting review",
                style = MaterialTheme.typography.titleMedium,
                color = bands.onPending,
            )
            Spacer(Modifier.height(4.dp))
            Text(
                text = backlogDescription(dates, today),
                style = MaterialTheme.typography.bodySmall,
                color = bands.onPending.copy(alpha = 0.88f),
            )
            Spacer(Modifier.height(12.dp))
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Button(
                    onClick = onOpen,
                    interactionSource = reviewInteraction,
                    modifier = Modifier
                        .heightIn(min = 48.dp)
                        .tactilePressScale(reviewInteraction),
                    shape = RoundedCornerShape(10.dp),
                ) {
                    Text(backlogActionLabel(dates, today))
                    Spacer(Modifier.size(6.dp))
                    Icon(
                        imageVector = Icons.AutoMirrored.Filled.ArrowForward,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                    )
                }
                if (dates.size > 1) {
                    TextButton(onClick = onOpenBulkCancel) {
                        Text("Cancel all…", color = bands.onPending)
                    }
                }
            }
            if (dates.size > 1) {
                TextButton(onClick = onMarkAllAbsent) {
                    Text("I missed all of them", color = bands.onPending)
                }
            }
        }
    }
}

@Composable
private fun TodayCard(
    state: DashboardUiState,
    onApproveToday: () -> Unit,
    onOpenDay: () -> Unit,
) {
    val plan = state.todayPlan
    val rows = remember(plan) { plan?.rows().orEmpty() }
    val haptics = LocalHapticFeedback.current
    val reducedMotion = LocalReducedMotion.current
    val markAllInteraction = remember { MutableInteractionSource() }

    GroupedTonalCard {
        Column(Modifier.padding(16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = "Today",
                    style = MaterialTheme.typography.titleMedium,
                    modifier = Modifier.weight(1f),
                )
                TextButton(onClick = onOpenDay) {
                    Text("Review")
                }
            }

            val emptyText = todayCardEmptyText(state.today, state.termEnd, plan)
            if (emptyText != null) {
                Text(
                    text = emptyText,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                Spacer(Modifier.height(2.dp))
                rows.forEachIndexed { index, row ->
                    if (index > 0) InternalRowDivider(insetStart = 20.dp)
                    TodayRow(
                        row = row,
                        code = state.courseById[row.courseId]?.code ?: "?",
                        onClick = onOpenDay,
                    )
                }
                if (state.unitsPendingToday > 0) {
                    Spacer(Modifier.height(12.dp))
                    Button(
                        onClick = {
                            if (!reducedMotion) {
                                haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                            }
                            onApproveToday()
                        },
                        interactionSource = markAllInteraction,
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .tactilePressScale(markAllInteraction),
                    ) {
                        Icon(
                            imageVector = AttendoIcons.DoneAll,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                        )
                        Spacer(Modifier.size(8.dp))
                        Text("Mark all present · ${hours(state.unitsPendingToday)}")
                    }
                } else if (rows.isNotEmpty() && state.backlog.isEmpty()) {
                    Spacer(Modifier.height(8.dp))
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Filled.CheckCircle,
                            contentDescription = null,
                            tint = bands.fullFg,
                            modifier = Modifier.size(16.dp),
                        )
                        Text(
                            text = "All caught up for today",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun TodayRow(
    row: DayRow,
    code: String,
    onClick: () -> Unit,
) {
    val mark = row.mark()
    val stored = (row as? DayRow.Stored)?.session
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        MarkSwatch(mark)
        Column(Modifier.weight(1f)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = code,
                    style = CodeRailStyle.copy(fontWeight = FontWeight.SemiBold),
                    color = MaterialTheme.colorScheme.onSurface,
                )
                KindTag(row.kind)
            }
            Text(
                text = listOfNotNull(row.slotLabel, row.room, stored?.originLabel()).joinToString(" · "),
                style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 2,
            )
            stored?.note?.takeIf { it.isNotBlank() }?.let { note ->
                Text(
                    text = note,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                )
            }
        }
        Text(
            text = row.statusLabel(),
            style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"),
            color = if (mark == DayMark.AWAITING_REVIEW) {
                MaterialTheme.colorScheme.onSurfaceVariant
            } else {
                bands.fgOnSurfaceFor(mark)
            },
            maxLines = 2,
            textAlign = TextAlign.End,
            modifier = Modifier.widthIn(max = 108.dp),
        )
    }
}

/**
 * One subject inside the grouped Courses surface:
 * - Row 1: monospace course code + pending status (left) and right-aligned tabular percentage.
 * - Row 2: full-width course name (up to 2 lines, zero single-line ellipsis).
 * - Row 3: full-width `5dp` Target Margin Gauge + wrapped advice line.
 */
@Composable
private fun CourseStatsRow(
    stats: CourseStats,
    termAdvice: TermTargetAdvice?,
    onClick: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 14.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.weight(1f),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = stats.course.code,
                    style = CodeRailStyle.copy(fontWeight = FontWeight.SemiBold),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                )
                if (stats.sessionsAwaitingReview > 0) {
                    Text(
                        text = "· ${stats.sessionsAwaitingReview} to mark",
                        style = MaterialTheme.typography.labelSmall,
                        color = bands.pendingFg,
                        maxLines = 1,
                    )
                }
            }
            Text(
                text = stats.percent.display(),
                style = NumericStyle,
                color = if (stats.isBelowTarget && stats.percent != null) {
                    bands.absentFg
                } else {
                    MaterialTheme.colorScheme.onSurface
                },
                textAlign = TextAlign.End,
                maxLines = 1,
                softWrap = false,
            )
        }
        Spacer(Modifier.height(3.dp))
        Text(
            text = stats.course.name,
            style = MaterialTheme.typography.titleMedium,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 2,
        )
        Spacer(Modifier.height(8.dp))
        AttendanceBar(
            tally = stats.tally,
            target = stats.course.targetPercent,
            height = 5.dp,
        )
        Spacer(Modifier.height(6.dp))
        if (termAdvice != null) {
            TargetAdviceLine(termAdvice)
        } else {
            TargetAdviceLine(stats.target)
        }
    }
}

/**
 * Pure presentation formatting for the backlog card's headline description.
 */
internal fun backlogDescription(dates: List<LocalDate>, today: LocalDate): String {
    if (dates.isEmpty()) return ""

    val phrase = when {
        dates.size == 1 && dates.first() == today -> "Today's classes are"
        dates.size == 1 -> "Classes from ${dates.first().shortLabel()} are"
        dates.last() == today -> "Classes from ${dates.first().shortLabel()} to today are"
        else -> "Classes from ${dates.first().shortLabel()} to ${dates.last().shortLabel()} are"
    }

    return "$phrase awaiting review. Unmarked classes count for nothing on either " +
        "side of the fraction until you review them."
}

internal fun backlogReviewTarget(dates: List<LocalDate>): LocalDate? = dates.firstOrNull()

internal fun backlogActionLabel(dates: List<LocalDate>, today: LocalDate): String {
    val target = backlogReviewTarget(dates) ?: return ""
    return if (target == today) "Review today" else "Review ${target.shortLabel()}"
}

internal fun todayCardEmptyText(
    today: LocalDate,
    termEnd: LocalDate,
    plan: DayPlan?,
): String? = when {
    today.isAfter(termEnd) -> "Term ended on ${termEnd.fullLabel()}."
    plan == null || !plan.isTeachingDay -> "Not a teaching day."
    !plan.hasAnything -> "Nothing timetabled."
    else -> null
}

internal fun backlogRangeDialogPhrase(dates: List<LocalDate>, today: LocalDate): String {
    if (dates.isEmpty()) return ""
    return when {
        dates.size == 1 && dates.first() == today -> "from today"
        dates.size == 1 -> "from ${dates.first().shortLabel()}"
        dates.last() == today -> "from ${dates.first().shortLabel()} to today"
        else -> "from ${dates.first().shortLabel()} to ${dates.last().shortLabel()}"
    }
}

@Composable
private fun TimetableMigrationBanner(
    notice: TimetableMigrationNotice,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val slotWord = if (notice.slotsMoved == 1) "slot" else "slots"
    val changeClause = if (notice.slotsMoved > 0) {
        "${notice.slotsMoved} $slotWord moved."
    } else if (notice.renamedCount > 0) {
        "${notice.renamedCount} subject${if (notice.renamedCount == 1) "" else "s"} renamed."
    } else {
        "Slots refreshed."
    }
    TonalAlertBanner(
        accentColor = MaterialTheme.colorScheme.primary,
        containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
        contentColor = MaterialTheme.colorScheme.onSurface,
        modifier = modifier,
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = "Timetable updated (effective ${notice.effectiveFrom.shortLabel()}) — " +
                    "$changeClause Past attendance wasn't touched.",
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = onDismiss) {
                Text("Got it")
            }
        }
    }
}
