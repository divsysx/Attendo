package com.attendo.ui.settings

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Switch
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.attendo.core.backup.AttendanceCsv
import com.attendo.core.backup.BackupCodec
import com.attendo.core.backup.BackupSummary
import com.attendo.core.rollover.SemesterRecordRenderer
import com.attendo.ui.components.AttendoPrimaryButton
import com.attendo.ui.components.AttendoSecondaryButton
import com.attendo.ui.components.AttendoTopBar
import com.attendo.ui.components.GroupedTonalCard
import com.attendo.ui.components.InternalRowDivider
import com.attendo.ui.components.LoadingPane
import com.attendo.ui.components.SectionHeaderWithInfo
import com.attendo.ui.components.SectionLabel
import com.attendo.ui.components.TonalAlertBanner
import com.attendo.ui.classes
import com.attendo.ui.courses
import com.attendo.ui.display
import com.attendo.ui.fullLabel
import com.attendo.ui.localLabel

/**
 * What the picker will let the student choose.
 *
 * JSON first, because that is what a backup is. The rest are here because plenty of file
 * managers and cloud drives hand a `.json` file back as `application/octet-stream` or
 * `text/plain`, and a filter that greys out the student's own backup — with no way to explain
 * why from inside the picker — is worse than one that also admits a stray text file. Narrowing
 * this is a convenience, never a check: the contents are validated on the way in regardless of
 * what the file claims to be, and the extension is not trusted on its own.
 */
private val IMPORT_MIME_TYPES = arrayOf(
    BackupCodec.MIME_TYPE,
    "text/json",
    "text/plain",
    "application/octet-stream",
)

// ---- Android's own backup: what the toggle says ---------------------------------
//
// Every sentence here is checked by AutomaticBackupWordingTest, because each one is a
// promise about a system Attendo does not control. "May", never "will"; "Android
// decides", never a claim that Attendo uploads anything; and the one hard limit said
// plainly — turning the toggle off cannot delete a backup Android has already stored.

internal val AUTOMATIC_BACKUP_TITLE: String = "Automatic backup"

internal val AUTOMATIC_BACKUP_OFF_NOTE: String =
    "Off. Uninstalling removes local data. A reinstall starts fresh. Keep an export " +
        "to restore your semester."

internal val AUTOMATIC_BACKUP_ON_NOTE: String =
    "On. Android may back up your courses and attendance to your Google account and " +
        "restore them after a reinstall or on a new phone. This is up to Android and " +
        "your backup settings. Backups usually run about once a day while charging, " +
        "idle and on Wi-Fi. Attendo has no way to check whether a copy exists. Turning " +
        "this off stops new copies but cannot delete one Android has already stored."

internal val AUTOMATIC_BACKUP_WHOSE_NOTE: String =
    "Android's own backup is not something Attendo uploads. Export a backup for a copy " +
        "you control."

internal val AUTOMATIC_BACKUP_CONFIRM_TITLE: String = "Turn on Android's automatic backup?"

internal val AUTOMATIC_BACKUP_CONFIRM_BODY: String =
    "Android may restore your data after a reinstall or on a new device. Android decides " +
        "when to back up and whether to restore. Attendo cannot check either. Turning " +
        "this off cannot delete a copy Android has already made. Use Export backup for a " +
        "copy you control."

// ---- Clear all Attendo data -----------------------------------------------------
//
// The words of the one destructive action in the app, pinned by the same test as the
// backup wording: the confirmation must say what is lost and that it is permanent, the
// hint must never promise that clearing deletes Android's copy of anything, and neither
// may suggest Attendo decides what Android does with its backups.

internal val CLEAR_ALL_BUTTON: String = "Clear all Attendo data"

internal val CLEAR_ALL_CONFIRM_TITLE: String = "Clear all Attendo data?"

internal val CLEAR_ALL_CONFIRM_BODY: String =
    "This permanently removes all Attendo data from this phone, including your attendance " +
        "and settings. This cannot be undone.\n\nYour Automatic backup setting is not " +
        "changed. Existing Android backups are not deleted."

internal val CLEAR_ALL_NOTE: String =
    "Clears local courses, classes, attendance and settings. Attendo starts fresh. " +
        "Export a backup first to keep your records."

internal val ANDROID_RESTORE_HINT: String =
    "Android may restore old data when you reinstall Attendo. To start fresh, use Clear " +
        "all Attendo data or App info → Storage → Clear storage. Neither deletes an " +
        "existing Android or Google backup. Attendo does not control these backups or " +
        "restores. A normal app update keeps your data."

/**
 * Export, import, and the "Automatic backup" toggle for Android's own backup.
 *
 * The screen is deliberately unhurried about importing. A restore replaces the whole term, so
 * the file is read and validated first, its contents are shown next to what is already on the
 * phone, and only then is there a button that does anything. The three buttons that touch the
 * file system all go through Android's picker — the app holds no storage permission and never
 * sees a path.
 *
 * The toggle gets the same patience in the other direction: turning it on is the one act here
 * that changes what an uninstall means, so it is asked about before it is done. Its words are
 * constants, pinned by a test, because "may" and "will" are the difference between describing
 * Android's backup and promising it.
 */
@Composable
fun BackupScreen(
    onBack: () -> Unit,
    viewModel: BackupViewModel = viewModel(factory = BackupViewModel.Factory),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()

    val saveBackup = rememberLauncherForActivityResult(
        ActivityResultContracts.CreateDocument(BackupCodec.MIME_TYPE),
    ) { target -> if (target != null) viewModel.exportBackup(target) }

    val saveSetAside = rememberLauncherForActivityResult(
        ActivityResultContracts.CreateDocument(BackupCodec.MIME_TYPE),
    ) { target -> if (target != null) viewModel.exportSetAsideAttendance(target) }

    val saveCsv = rememberLauncherForActivityResult(
        ActivityResultContracts.CreateDocument(AttendanceCsv.MIME_TYPE),
    ) { target -> if (target != null) viewModel.exportCsv(target) }

    val savePdf = rememberLauncherForActivityResult(
        ActivityResultContracts.CreateDocument(SemesterRecordRenderer.MIME_TYPE),
    ) { target -> if (target != null) viewModel.exportPdf(target) }

    val openBackup = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenDocument(),
    ) { source -> if (source != null) viewModel.preview(source) }

    // Set when the student flips the toggle on, cleared by either button of the dialog
    // that asks about it. Turning it off needs no such step.
    var confirmAutomaticBackup by remember { mutableStateOf(false) }

    // The clear-all confirmation is a second, deliberate step on top: the button is not
    // the action, the button asks. Cleared by Cancel, or by Clear all data — which is the
    // only path that ever calls into the ViewModel for this.
    var confirmClearAll by remember { mutableStateOf(false) }

    val listState = rememberLazyListState()
    val scrolled by remember { derivedStateOf { listState.canScrollBackward } }

    Column(Modifier.fillMaxSize()) {
        AttendoTopBar(title = "Data & backup", onBack = onBack, showDivider = scrolled)

        if (!state.loaded) {
            LoadingPane()
        } else {
            BackupContent(
                state = state,
                listState = listState,
                onExportBackup = { saveBackup.launch(viewModel.suggestedBackupFileName()) },
                onExportSetAside = { saveSetAside.launch(viewModel.suggestedSetAsideFileName()) },
                onImportBackup = { openBackup.launch(IMPORT_MIME_TYPES) },
                onExportPdf = { savePdf.launch(viewModel.suggestedPdfFileName()) },
                onExportCsv = { saveCsv.launch(viewModel.suggestedCsvFileName()) },
                onUndo = viewModel::undoLastRestore,
                onAndroidBackupChecked = { checked ->
                    if (checked) confirmAutomaticBackup = true
                    else viewModel.setAndroidBackupEnabled(false)
                },
                onClearAllData = { confirmClearAll = true },
            )
        }
    }

    if (confirmAutomaticBackup) {
        AlertDialog(
            onDismissRequest = { confirmAutomaticBackup = false },
            containerColor = MaterialTheme.colorScheme.surface,
            title = { Text(AUTOMATIC_BACKUP_CONFIRM_TITLE) },
            text = {
                Text(
                    text = AUTOMATIC_BACKUP_CONFIRM_BODY,
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    confirmAutomaticBackup = false
                    viewModel.setAndroidBackupEnabled(true)
                }) { Text("Turn on") }
            },
            dismissButton = {
                TextButton(onClick = { confirmAutomaticBackup = false }) { Text("Not now") }
            },
        )
    }

    // Ordered after the working dialog by the `when` below: once Clear is pressed the
    // confirmation is replaced by the undialogurable "Clearing everything…" — there is no
    // moment where the screen looks finished before the process actually restarts.
    if (confirmClearAll) {
        AlertDialog(
            onDismissRequest = { confirmClearAll = false },
            containerColor = MaterialTheme.colorScheme.surface,
            title = { Text(CLEAR_ALL_CONFIRM_TITLE) },
            text = {
                Text(
                    text = CLEAR_ALL_CONFIRM_BODY,
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    confirmClearAll = false
                    viewModel.clearAllData()
                }) {
                    Text("Clear all data", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmClearAll = false }) { Text("Cancel") }
            },
        )
    }

    val task = state.task
    val pending = state.pending
    val notice = state.notice
    when {
        // Order matters. The confirmation stays in the state while the restore runs, so the
        // working dialog has to win — and it takes no dismissal, because a half-interrupted
        // restore is the one outcome worth designing against.
        task != null -> WorkingDialog(task)

        pending != null -> RestorePreviewDialog(
            pending = pending,
            current = state.current,
            onConfirm = viewModel::confirmRestore,
            onDismiss = viewModel::cancelPending,
        )

        notice != null -> NoticeDialog(notice = notice, onDismiss = viewModel::dismissNotice)
    }
}

@Composable
private fun BackupContent(
    state: BackupUiState,
    listState: LazyListState,
    onExportBackup: () -> Unit,
    onExportSetAside: () -> Unit,
    onImportBackup: () -> Unit,
    onExportPdf: () -> Unit,
    onExportCsv: () -> Unit,
    onUndo: () -> Unit,
    onAndroidBackupChecked: (Boolean) -> Unit,
    onClearAllData: () -> Unit,
) {
    LazyColumn(
        state = listState,
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 32.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item { SectionLabel("On this phone") }
        item {
            val current = state.current
            if (current == null) {
                TonalAlertBanner(
                    accentColor = MaterialTheme.colorScheme.error,
                    containerColor = MaterialTheme.colorScheme.errorContainer,
                    contentColor = MaterialTheme.colorScheme.onErrorContainer,
                ) {
                    Text(
                        text = "Couldn't load your data. Reopen this screen before exporting.",
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            } else {
                GroupedTonalCard {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Fact("Courses", courseCount(current))
                        InternalRowDivider(insetStart = 0.dp)
                        Fact("Classes", classCount(current))
                        InternalRowDivider(insetStart = 0.dp)
                        Fact("Attendance", current.overallPercent.display())
                        InternalRowDivider(insetStart = 0.dp)
                        Fact("History", historyRange(current))
                    }
                }
            }
        }

        item {
            SectionHeaderWithInfo(
                title = "Backup file",
                explanation = "A JSON backup includes courses, attendance, cancellations and " +
                    "reasons, moved classes, current and retired timetable slots, semester " +
                    "dates, holidays and targets. Keep a copy outside this phone so you can " +
                    "restore it if the phone is lost.",
            )
        }
        item {
            GroupedTonalCard {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    AttendoPrimaryButton(onClick = onExportBackup, modifier = Modifier.fillMaxWidth()) {
                        Text("Export backup (JSON)")
                    }
                    AttendoSecondaryButton(onClick = onImportBackup, modifier = Modifier.fillMaxWidth()) {
                        Text("Import backup (JSON)")
                    }
                }
            }
        }

        item {
            SectionHeaderWithInfo(
                title = "Records & spreadsheet",
                explanation = "PDF saves a printable semester summary. CSV lists each class " +
                    "with its date, course, type, planned hours, attended hours and status. " +
                    "Neither format preserves everything needed for a restore. Use a JSON " +
                    "backup to restore your data.",
            )
        }
        item {
            GroupedTonalCard {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    AttendoSecondaryButton(onClick = onExportPdf, modifier = Modifier.fillMaxWidth()) {
                        Text("Export semester record (PDF)")
                    }
                    AttendoSecondaryButton(onClick = onExportCsv, modifier = Modifier.fillMaxWidth()) {
                        Text("Export attendance (CSV)")
                    }
                }
            }
        }

        if (state.hasSetAsideAttendance) {
            item {
                SectionHeaderWithInfo(
                    title = "Removed account copy",
                    explanation = "A copy of a removed account's attendance was kept on this " +
                        "phone in Attendo's backup format. Export it to save a copy outside " +
                        "this phone or import it later.",
                )
            }
            item {
                GroupedTonalCard {
                    Column(modifier = Modifier.padding(16.dp)) {
                        AttendoSecondaryButton(
                            onClick = onExportSetAside,
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text("Export set-aside attendance (JSON)")
                        }
                    }
                }
            }
        }

        if (state.canUndo) {
            item {
                SectionHeaderWithInfo(
                    title = "Undo",
                    explanation = "You can undo the last import once. Restoring your previous " +
                        "data replaces the current records and uses up the saved copy.",
                )
            }
            item {
                GroupedTonalCard {
                    Column(modifier = Modifier.padding(16.dp)) {
                        AttendoSecondaryButton(onClick = onUndo, modifier = Modifier.fillMaxWidth()) {
                            Text("Restore previous data")
                        }
                    }
                }
            }
        }

        item {
            SectionHeaderWithInfo(
                title = "Moving to a new phone",
                explanation = "1. Export a backup somewhere both phones can access.\n" +
                    "2. Install and open Attendo on the new phone.\n" +
                    "3. Import the backup and check the preview before replacing your data.\n" +
                    "4. Compare attendance on both phones before wiping the old one.",
            )
        }

        item {
            SectionHeaderWithInfo(
                title = "Android's own backup",
                explanation = "$AUTOMATIC_BACKUP_WHOSE_NOTE\n\n$ANDROID_RESTORE_HINT",
            )
        }
        item {
            GroupedTonalCard {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .toggleable(
                                value = state.androidBackupEnabled,
                                role = Role.Switch,
                                onValueChange = onAndroidBackupChecked,
                            ),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = AUTOMATIC_BACKUP_TITLE,
                            style = MaterialTheme.typography.bodyLarge,
                            modifier = Modifier.weight(1f),
                        )
                        Switch(
                            checked = state.androidBackupEnabled,
                            onCheckedChange = null,
                        )
                    }
                    Note(if (state.androidBackupEnabled) AUTOMATIC_BACKUP_ON_NOTE else AUTOMATIC_BACKUP_OFF_NOTE)
                }
            }
        }

        item {
            SectionHeaderWithInfo(
                title = "Clear all data",
                explanation = CLEAR_ALL_NOTE,
            )
        }
        item {
            GroupedTonalCard {
                Column(modifier = Modifier.padding(16.dp)) {
                    OutlinedButton(
                        onClick = onClearAllData,
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp),
                        colors = ButtonDefaults.outlinedButtonColors(
                            contentColor = MaterialTheme.colorScheme.error,
                        ),
                    ) {
                        Text(CLEAR_ALL_BUTTON)
                    }
                }
            }
        }
    }
}

// ---- import preview ---------------------------------------------------------

/**
 * What is in the file, next to what it would replace.
 *
 * Everything here comes from a backup that has already been read, checksummed and validated,
 * so the numbers are the ones that would actually land — not a guess from the file's name.
 */
@Composable
private fun RestorePreviewDialog(
    pending: PendingImport,
    current: BackupSummary?,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
) {
    val incoming = pending.summary
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = MaterialTheme.colorScheme.surface,
        title = { Text("Replace current data with this backup?") },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                pending.fileName?.let { name ->
                    Text(
                        text = name,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Spacer(Modifier.height(4.dp))
                }

                Fact("Exported", incoming.exportedAt.localLabel())
                Fact("Written by", incoming.writtenBy)
                Fact("Courses", courseCount(incoming))
                Fact("Classes", classCount(incoming))
                Fact("Attendance", incoming.overallPercent.display())
                Fact("History", historyRange(incoming))
                Fact("Semester dates", "${incoming.termStart.fullLabel()} – ${incoming.termEnd.fullLabel()}")
                Fact("Holidays", incoming.holidays.toString())
                Fact("Working Saturdays", incoming.workingSaturdays.toString())
                if (incoming.cancelledSessions > 0) {
                    Fact("Cancelled", incoming.cancelledSessions.toString())
                }
                if (incoming.rescheduledSessions > 0) {
                    Fact("Moved", incoming.rescheduledSessions.toString())
                }
                if (incoming.adhocSessions > 0) {
                    Fact("Extra classes", incoming.adhocSessions.toString())
                }
                incoming.section?.let { section ->
                    Fact("Section", listOfNotNull(section, incoming.batch).joinToString(" · "))
                }

                Spacer(Modifier.height(8.dp))

                if (incoming.isEmpty) {
                    Note(
                        "This backup is empty. Restoring it removes all current courses and classes.",
                        error = true,
                    )
                    Spacer(Modifier.height(4.dp))
                }

                if (incoming.formatVersion < BackupCodec.FORMAT_VERSION) {
                    Note(
                        "Attendo upgraded this backup from format ${incoming.formatVersion} " +
                            "to ${BackupCodec.FORMAT_VERSION}.",
                    )
                    Spacer(Modifier.height(4.dp))
                }

                Note(text = restorePreviewCurrentDataNote(current))
            }
        },
        confirmButton = {
            TextButton(onClick = onConfirm) {
                Text("Replace", color = MaterialTheme.colorScheme.error)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("Cancel") }
        },
    )
}

// ---- outcome ----------------------------------------------------------------

@Composable
private fun NoticeDialog(
    notice: BackupNotice,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = MaterialTheme.colorScheme.surface,
        title = { Text(if (notice.ok) "Done" else "Couldn't complete the operation") },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(text = notice.message, style = MaterialTheme.typography.bodyMedium)

                // The second line: what to do about it. Its own paragraph rather than a longer
                // first sentence, because the two say different kinds of thing.
                notice.hint?.let { hint ->
                    Text(
                        text = hint,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) { Text("OK") }
        },
    )
}

@Composable
private fun WorkingDialog(task: BackupTask) {
    AlertDialog(
        onDismissRequest = {},
        containerColor = MaterialTheme.colorScheme.surface,
        text = {
            Row(verticalAlignment = Alignment.CenterVertically) {
                CircularProgressIndicator(Modifier.size(20.dp))
                Spacer(Modifier.width(12.dp))
                Text(text = task.label, style = MaterialTheme.typography.bodyMedium)
            }
        },
        confirmButton = {},
    )
}

// ---- pieces -----------------------------------------------------------------

/** A label with its value on the right — the shape of every line of both summaries. */
@Composable
private fun Fact(label: String, value: String) {
    Row(Modifier.fillMaxWidth()) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.weight(1f),
        )
        Text(
            text = value,
            style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
            textAlign = TextAlign.End,
            modifier = Modifier.weight(1.3f),
        )
    }
}

/** Explanatory text. [error] is for the sentences that are a warning rather than a note. */
@Composable
private fun Note(text: String, error: Boolean = false) {
    Text(
        text = text,
        style = MaterialTheme.typography.bodySmall,
        color = if (error) {
            MaterialTheme.colorScheme.error
        } else {
            MaterialTheme.colorScheme.onSurfaceVariant
        },
    )
}

// ---- labels -----------------------------------------------------------------

private val BackupTask.label: String
    get() = when (this) {
        BackupTask.EXPORTING -> "Saving backup…"
        BackupTask.WRITING_CSV -> "Saving CSV…"
        BackupTask.WRITING_PDF -> "Saving PDF…"
        BackupTask.READING -> "Checking backup…"
        BackupTask.RESTORING -> "Restoring backup. Keep Attendo open."
        BackupTask.UNDOING -> "Restoring previous data…"
        BackupTask.CLEARING -> "Clearing data. Keep Attendo open."
    }

/**
 * Current-data note in the restore preview dialog: distinguishes genuinely empty data from an
 * unavailable summary so the preview never reassures the user when current data couldn't be read.
 */
internal fun restorePreviewCurrentDataNote(current: BackupSummary?): String = when {
    current == null ->
        "Couldn't check your current data. Restoring this backup replaces existing attendance records."
    current.isEmpty ->
        "No existing courses or classes to replace."
    else ->
        "This replaces your current attendance data, including ${courseCount(current)} and " +
            "${classes(current.sessions)}. Existing records are deleted. Attendo saves a copy " +
            "first, so you can undo the import once from this screen."
}

/** "6 courses", with the archived ones called out — they still carry their history. */
private fun courseCount(summary: BackupSummary): String =
    courses(summary.courses) +
        if (summary.archivedCourses > 0) " (${summary.archivedCourses} archived)" else ""

/** "148 (96 marked)" */
private fun classCount(summary: BackupSummary): String =
    if (summary.sessions == 0) "Nothing yet"
    else "${summary.sessions} (${summary.reviewedSessions} marked)"

/** "3 Aug 2026 – 18 Aug 2026" — the span the file actually covers, not the term's. */
private fun historyRange(summary: BackupSummary): String {
    val first = summary.firstSession
    val last = summary.lastSession
    return when {
        first == null || last == null -> "Nothing yet"
        first == last -> first.fullLabel()
        else -> "${first.fullLabel()} – ${last.fullLabel()}"
    }
}
