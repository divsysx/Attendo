package com.attendo.ui.settings

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.attendo.core.model.AttendanceBasis
import com.attendo.data.ThemePreference
import com.attendo.ui.AttendoIcons
import com.attendo.ui.components.AttendoDatePickerDialog
import com.attendo.ui.components.AttendoTopBar
import com.attendo.ui.components.BriefMessage
import com.attendo.ui.components.ChipChoice
import com.attendo.ui.components.ExplanationToggleButton
import com.attendo.ui.components.GroupedTonalCard
import com.attendo.ui.components.InlineExplanationPanel
import com.attendo.ui.components.InternalRowDivider
import com.attendo.ui.components.LoadingPane
import com.attendo.ui.components.SectionHeaderWithInfo
import com.attendo.ui.components.SectionLabel
import com.attendo.ui.components.TonalAlertBanner
import com.attendo.ui.classes
import com.attendo.ui.courses
import com.attendo.ui.fullLabel
import com.attendo.ui.theme.LocalShowDetailedExplanations

/** As much of a name as the top bar can show next to the date. */
private const val MAX_NAME_LENGTH = 24

/**
 * The project's home, opened by the star row and by the "View source code" line under it.
 *
 * One constant rather than two literals: a footer that pointed at the repo from one row and
 * somewhere else from the next would be a footer nobody could trust.
 */
internal const val GITHUB_REPO_URL = "https://github.com/divsysx/Attendo"

/** Where a student who wants to say thank you can. The app never asks for it. */
internal const val SUPPORT_URL = "https://buymeacoffee.com/divsysx"

/**
 * The term's shape: when it runs, which days it does not, and what counts as a pass.
 */
@Composable
fun SettingsScreen(
    onBack: () -> Unit,
    onSeed: () -> Unit,
    onOpenBackup: () -> Unit,
    onOpenAccount: () -> Unit,
    onOpenMyCommunity: () -> Unit,
    onOpenReportingIdentity: () -> Unit,
    onOpenTargets: () -> Unit,
    onOpenHolidays: () -> Unit,
    onOpenWorkingSaturdays: () -> Unit,
    onOpenRollover: () -> Unit = {},
    viewModel: SettingsViewModel = viewModel(factory = SettingsViewModel.Factory),
    accountViewModel: AccountViewModel = viewModel(factory = AccountViewModel.Factory),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    var dialog by remember { mutableStateOf<SettingsDialog?>(null) }
    var feedbackOpen by remember { mutableStateOf(false) }
    val listState = rememberLazyListState()
    val scrolled by remember {
        derivedStateOf {
            listState.firstVisibleItemIndex > 0 || listState.firstVisibleItemScrollOffset > 0
        }
    }

    if (feedbackOpen) {
        FeedbackSection(
            appVersion = state.version.name.ifBlank { "unknown" },
            onDismiss = { feedbackOpen = false },
        )
    }

    Column(Modifier.fillMaxSize()) {
        AttendoTopBar(
            title = "Settings",
            onBack = onBack,
            showDivider = scrolled,
        )

        if (!state.loaded) {
            LoadingPane()
        } else {
            SettingsContent(
                state = state,
                listState = listState,
                viewModel = viewModel,
                accountViewModel = accountViewModel,
                onSeed = onSeed,
                onOpenBackup = onOpenBackup,
                onOpenAccount = onOpenAccount,
                onOpenMyCommunity = onOpenMyCommunity,
                onOpenReportingIdentity = onOpenReportingIdentity,
                onOpenTargets = onOpenTargets,
                onOpenHolidays = onOpenHolidays,
                onOpenWorkingSaturdays = onOpenWorkingSaturdays,
                onOpenRollover = onOpenRollover,
                onFeedback = { feedbackOpen = true },
                onDialog = { dialog = it },
            )
        }
    }

    when (dialog) {
        SettingsDialog.TermStart -> AttendoDatePickerDialog(
            initial = state.calendar.termStart,
            latest = state.calendar.termEnd,
            onPick = viewModel::setTermStart,
            onDismiss = { dialog = null },
        )

        SettingsDialog.TermEnd -> AttendoDatePickerDialog(
            initial = state.calendar.termEnd,
            earliest = state.calendar.termStart,
            onPick = viewModel::setTermEnd,
            onDismiss = { dialog = null },
        )

        SettingsDialog.JoiningDate -> AttendoDatePickerDialog(
            initial = state.attendanceStart.joinedOn
                ?: state.today.coerceIn(state.calendar.termStart, state.calendar.termEnd),
            earliest = state.calendar.termStart,
            latest = state.calendar.termEnd,
            onPick = viewModel::setJoiningDate,
            onDismiss = { dialog = null },
        )

        SettingsDialog.DisplayName -> NameDialog(
            initial = state.nameFieldValue,
            onConfirm = { name ->
                viewModel.setDisplayName(name)
                dialog = null
            },
            onDismiss = { dialog = null },
        )

        null -> Unit
    }
}

@Composable
private fun SettingsContent(
    state: SettingsUiState,
    listState: LazyListState,
    viewModel: SettingsViewModel,
    accountViewModel: AccountViewModel,
    onSeed: () -> Unit,
    onOpenBackup: () -> Unit,
    onOpenAccount: () -> Unit,
    onOpenMyCommunity: () -> Unit,
    onOpenReportingIdentity: () -> Unit,
    onOpenTargets: () -> Unit,
    onOpenHolidays: () -> Unit,
    onOpenWorkingSaturdays: () -> Unit,
    onOpenRollover: () -> Unit,
    onFeedback: () -> Unit,
    onDialog: (SettingsDialog) -> Unit,
) {
    val calendar = state.calendar
    val context = LocalContext.current
    var linkError by remember { mutableStateOf<String?>(null) }
    val result = state.timetableCheckStatus?.takeUnless { state.timetableChecking }
    (linkError ?: result)?.let { message ->
        Popup(alignment = Alignment.BottomCenter) {
            BriefMessage(
                message,
                onDismiss = {
                    if (linkError != null) linkError = null else viewModel.dismissTimetableStatus()
                },
                modifier = Modifier.padding(16.dp),
            )
        }
    }
    val updateState by viewModel.updateState.collectAsStateWithLifecycle()
    val appearance by viewModel.appearance.collectAsStateWithLifecycle()
    val accountState by accountViewModel.state.collectAsStateWithLifecycle()

    LazyColumn(
        state = listState,
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 32.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item { SectionLabel("You") }
        item {
            GroupedTonalCard {
                SettingRow(
                    label = "Your name",
                    value = state.displayNameLabel,
                    explanation = "Used for greetings and backup previews. It isn't a login. " +
                        "Your name syncs with your settings when you sign in. Otherwise, " +
                        "it stays on this phone.",
                    onClick = { onDialog(SettingsDialog.DisplayName) },
                )
                if (accountState.available) {
                    InternalRowDivider()
                    SettingRow(
                        label = "Manage your Attendo account",
                        value = "Open",
                        explanation = "Manage your GitHub sign-in, attendance sync and Community identity.",
                        onClick = onOpenAccount,
                    )
                }
            }
        }

        item { SectionLabel("Targets & semester", Modifier.padding(top = 4.dp)) }
        item {
            GroupedTonalCard {
                state.pendingRollover?.let { pending ->
                    PendingRolloverRow(
                        targetLabel = pending.bundled.label,
                        onClick = onOpenRollover,
                    )
                    InternalRowDivider()
                }
                SettingRow(
                    label = "Attendance Targets",
                    value = state.targetsSummary,
                    explanation = "Set your overall target, the default for new courses or one " +
                        "target for all active courses.",
                    onClick = onOpenTargets,
                )
                InternalRowDivider()
                SettingRow(
                    label = "Starts",
                    value = calendar.termStart.fullLabel(),
                    onClick = { onDialog(SettingsDialog.TermStart) },
                )
                InternalRowDivider()
                SettingRow(
                    label = "Ends",
                    value = calendar.termEnd.fullLabel(),
                    onClick = { onDialog(SettingsDialog.TermEnd) },
                )
                InternalRowDivider()
                SettingRow(
                    label = "Holidays",
                    value = state.holidaysSummary,
                    explanation = "Unmarked classes on holidays are cancelled. They don't affect your percentage.",
                    onClick = onOpenHolidays,
                )
                // Hidden outright for a section the timetable teaches on Saturday every week.
                if (!state.saturdayIsRecurring) {
                    InternalRowDivider()
                    SettingRow(
                        label = "Working Saturdays",
                        value = state.workingSaturdaysSummary,
                        onClick = onOpenWorkingSaturdays,
                    )
                }
            }
        }
        item {
            val teachingDaysLabel = if (state.teachingDays == 1) {
                "1 teaching day"
            } else {
                "${state.teachingDays} teaching days"
            }
            Text(
                text = "$teachingDaysLabel · ${state.teachingDaysSoFar} elapsed",
                style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 4.dp),
            )
        }

        item { SectionLabel("Your section", Modifier.padding(top = 4.dp)) }
        item {
            GroupedTonalCard {
                Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            text = state.sectionLabel,
                            style = MaterialTheme.typography.bodyLarge,
                            modifier = Modifier.weight(1f),
                        )
                        if (state.settings.section != null) {
                            TextButton(onClick = viewModel::clearSection) { Text("Clear") }
                        }
                        TextButton(onClick = onSeed) { Text("Add courses") }
                    }
                    Text(
                        text = "Tracking ${courses(state.courseCount)} · " +
                            "${classes(state.markedSessions)} marked",
                        style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                InternalRowDivider()
                SettingRow(
                    label = "Check for timetable update",
                    value = state.timetableCheckStatus?.takeIf { state.timetableChecking }
                        ?: state.timetableRevision.ifBlank { "Check" },
                    explanation = "Check for timetable changes or a new semester without updating the app.",
                    onClick = viewModel::checkForTimetableUpdate,
                )
            }
        }

        item {
            SectionHeaderWithInfo(
                title = "Attendance counted from",
                explanation = "${state.attendanceStart.basis.explanation} Joined late? " +
                    "Choose your joining date. Earlier classes remain in your history.",
                modifier = Modifier.padding(top = 4.dp),
            )
        }
        item {
            val start = state.attendanceStart
            GroupedTonalCard {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    ChipChoice(
                        options = AttendanceBasis.entries,
                        selected = start.basis,
                        label = { it.label },
                        onSelect = viewModel::setAttendanceBasis,
                    )
                }
                InternalRowDivider()
                SettingRow(
                    label = "Your joining date",
                    value = start.joinedOn?.fullLabel() ?: "Not set",
                    onClick = { onDialog(SettingsDialog.JoiningDate) },
                )
                if (start.isIncomplete) {
                    TonalAlertBanner(
                        accentColor = MaterialTheme.colorScheme.error,
                        containerColor = MaterialTheme.colorScheme.errorContainer,
                        contentColor = MaterialTheme.colorScheme.onErrorContainer,
                        modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 14.dp),
                    ) {
                        Text(
                            text = "Until you choose a date, attendance counts from the semester start.",
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                }
            }
        }

        item { SectionLabel("Appearance", Modifier.padding(top = 4.dp)) }
        item {
            GroupedTonalCard {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(text = "Theme", style = MaterialTheme.typography.bodyLarge)
                    ChipChoice(
                        options = ThemePreference.entries,
                        selected = appearance.theme,
                        label = ::themeLabel,
                        onSelect = viewModel::setTheme,
                    )
                }
                InternalRowDivider()
                SettingSwitchRow(
                    label = "Use dynamic colours",
                    checked = appearance.dynamicColors,
                    explanation = "Use your device colours when available. Turn this off to use " +
                        "Attendo's colours.",
                    onCheckedChange = viewModel::setDynamicColors,
                )
                InternalRowDivider()
                SettingSwitchRow(
                    label = "Show detailed explanations",
                    checked = appearance.showDetailedExplanations,
                    explanation = "Show all help notes in Settings.",
                    onCheckedChange = viewModel::setShowDetailedExplanations,
                )
            }
        }

        item { SectionLabel("Data & community", Modifier.padding(top = 4.dp)) }
        item {
            GroupedTonalCard {
                SettingRow(
                    label = "Export or import a backup",
                    value = "Open",
                    explanation = "Save a backup outside this phone. Import it to restore " +
                        "attendance on another device.",
                    onClick = onOpenBackup,
                )
                InternalRowDivider()
                SettingRow(
                    label = "My reports and polls",
                    value = "Open",
                    explanation = "View, undo or withdraw your reports and polls. They use a " +
                        "random, anonymous ID.",
                    onClick = onOpenMyCommunity,
                )
                InternalRowDivider()
                SettingRow(
                    label = "Move or restore my reporting identity",
                    value = "Open",
                    explanation = "Move your reporting ID with an encrypted .atid file. Regular " +
                        "backups exclude it. The old phone has 24 hours to cancel.",
                    onClick = onOpenReportingIdentity,
                )
                InternalRowDivider()
                SettingRow(
                    label = "Report a bug or suggest an improvement",
                    value = "Send",
                    explanation = "Opens a draft in your email app. You choose whether to send it.",
                    onClick = onFeedback,
                )
            }
        }

        item {
            SectionHeaderWithInfo(
                title = "How attendance is calculated",
                explanation = "Attendance is hours attended divided by hours held. One hour of " +
                    "a two-hour lab counts as 50%. Overall attendance uses total hours across " +
                    "courses. Cancelled and unmarked classes don't count.",
                modifier = Modifier.padding(top = 4.dp),
            )
        }

        if (state.problems.isNotEmpty()) {
            item { SectionLabel("Timetable problems", Modifier.padding(top = 4.dp)) }
            item {
                TonalAlertBanner(
                    accentColor = MaterialTheme.colorScheme.error,
                    containerColor = MaterialTheme.colorScheme.errorContainer,
                    contentColor = MaterialTheme.colorScheme.onErrorContainer,
                ) {
                    Text(
                        text = "Couldn't read these timetable lines. Their bookings are missing " +
                            "from Rooms.",
                        style = MaterialTheme.typography.bodySmall,
                    )
                    state.problems.forEach { problem ->
                        Text(
                            text = problem.toString(),
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                }
            }
        }

        if (state.update.supported) {
            item { SectionLabel("Updates", Modifier.padding(top = 4.dp)) }
            item {
                UpdatesSection(
                    panel = state.update,
                    state = updateState,
                    onCheck = viewModel::checkForUpdates,
                    onDownload = viewModel::downloadUpdate,
                    onCancelDownload = viewModel::cancelUpdateDownload,
                    onInstall = viewModel::installUpdate,
                    onDismiss = viewModel::dismissUpdate,
                )
            }
        }

        item {
            Spacer(Modifier.height(4.dp))
            SectionLabel("About")
        }
        item {
            GroupedTonalCard {
                Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp)) {
                    Text(text = "Attendo", style = MaterialTheme.typography.bodyLarge)
                    Text(
                        text = state.versionLabel,
                        style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                InternalRowDivider()
                SettingLinkRow(
                    icon = Icons.Filled.Star,
                    label = "Enjoying Attendo? Star the project on GitHub",
                    subtitle = "View source code. Attendo uses the MIT licence.",
                    value = "GitHub",
                    onClick = { linkError = context.openUrl(GITHUB_REPO_URL) },
                )
                InternalRowDivider()
                SettingLinkRow(
                    icon = AttendoIcons.LocalCafe,
                    label = "Support development",
                    subtitle = "Attendo is free, with no ads or paid plans. A coffee is a " +
                        "one-time contribution.",
                    value = "Buy me a coffee",
                    onClick = { linkError = context.openUrl(SUPPORT_URL) },
                )
            }
        }
    }
}

/** The words on the three theme chips — a preference, so "System default" not "Auto". */
internal fun themeLabel(theme: ThemePreference): String = when (theme) {
    ThemePreference.SYSTEM -> "System default"
    ThemePreference.LIGHT -> "Light"
    ThemePreference.DARK -> "Dark"
}

@Composable
private fun PendingRolloverRow(
    targetLabel: String,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = "New semester available",
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurface,
            )
            Text(
                text = targetLabel,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        Text(
            text = "Start new semester",
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.primary,
        )
    }
}

@Composable
private fun SettingRow(
    label: String,
    value: String,
    onClick: () -> Unit,
    explanation: String? = null,
) {
    val globalExpanded = LocalShowDetailedExplanations.current
    var expanded by rememberSaveable(label, globalExpanded) { mutableStateOf(globalExpanded) }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(
                start = 16.dp,
                end = if (explanation != null) 6.dp else 16.dp,
                top = 10.dp,
                bottom = 10.dp,
            ),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.bodyLarge,
                modifier = Modifier.weight(1f),
            )
            Text(
                text = value,
                style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (explanation != null) {
                ExplanationToggleButton(
                    expanded = expanded,
                    label = label,
                    onToggle = { expanded = !expanded },
                )
            }
        }
        if (explanation != null) {
            InlineExplanationPanel(
                visible = expanded,
                text = explanation,
                modifier = Modifier.padding(end = 10.dp),
            )
        }
    }
}

@Composable
private fun SettingSwitchRow(
    label: String,
    checked: Boolean,
    explanation: String,
    onCheckedChange: (Boolean) -> Unit,
) {
    val globalExpanded = LocalShowDetailedExplanations.current
    var expanded by rememberSaveable(label, globalExpanded) { mutableStateOf(globalExpanded) }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 16.dp, end = 12.dp, top = 8.dp, bottom = 10.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.bodyLarge,
                modifier = Modifier
                    .weight(1f)
                    .clickable { onCheckedChange(!checked) }
                    .padding(vertical = 8.dp),
            )
            ExplanationToggleButton(
                expanded = expanded,
                label = label,
                onToggle = { expanded = !expanded },
            )
            Switch(
                checked = checked,
                onCheckedChange = onCheckedChange,
                modifier = Modifier.semantics { contentDescription = label },
            )
        }
        InlineExplanationPanel(
            visible = expanded,
            text = explanation,
            modifier = Modifier.padding(end = 4.dp),
        )
    }
}

@Composable
private fun SettingLinkRow(
    icon: ImageVector,
    label: String,
    subtitle: String,
    value: String,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 14.dp),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier
                .padding(top = 2.dp)
                .size(20.dp),
        )
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(text = label, style = MaterialTheme.typography.bodyLarge)
            Text(
                text = subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                text = value,
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.primary,
                modifier = Modifier.padding(top = 4.dp),
            )
        }
    }
}

/**
 * What Attendo should call you — one text field, stored on this phone.
 */
@Composable
private fun NameDialog(
    initial: String,
    onConfirm: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    var text by rememberSaveable { mutableStateOf(initial) }

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = MaterialTheme.colorScheme.surface,
        title = { Text("Your name") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                OutlinedTextField(
                    value = text,
                    onValueChange = { typed -> if (typed.length <= MAX_NAME_LENGTH) text = typed },
                    label = { Text("First name") },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(
                        capitalization = KeyboardCapitalization.Words,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                )
                Spacer(Modifier.height(8.dp))
                Text(
                    text = "Leave blank to use \"Hi\".",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        },
        confirmButton = {
            TextButton(onClick = { onConfirm(text) }) { Text("Save") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

private sealed interface SettingsDialog {
    data object TermStart : SettingsDialog
    data object TermEnd : SettingsDialog
    data object JoiningDate : SettingsDialog
    data object DisplayName : SettingsDialog
}
