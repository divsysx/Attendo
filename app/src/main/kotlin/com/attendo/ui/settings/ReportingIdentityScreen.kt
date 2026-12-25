package com.attendo.ui.settings

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.attendo.data.community.AtidCodec
import com.attendo.ui.components.AttendoPrimaryButton
import com.attendo.ui.components.AttendoSecondaryButton
import com.attendo.ui.components.AttendoTopBar
import com.attendo.ui.components.GroupedTonalCard
import com.attendo.ui.components.SectionHeaderWithInfo
import com.attendo.ui.components.SectionLabel
import com.attendo.ui.components.TonalAlertBanner
import com.attendo.ui.localLabel
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import kotlinx.coroutines.delay

/**
 * The `.atid` import picker's filter, and why it is this loose: file managers and
 * cloud drives hand an `.atid` file back as `application/octet-stream` or
 * `text/plain`, and greying out the student's own identity file — with no way to
 * explain why from inside the picker — is worse than admitting a stray text file.
 * The contents are validated on the way in; the filter is a convenience, never a check.
 */
private val IDENTITY_MIME_TYPES = arrayOf(
    AtidCodec.MIME_TYPE,
    "text/plain",
)

/** Export passphrases are refused below this length — a guessable one is no protection. */
private const val MIN_PASSPHRASE = 8

// ---- the confidential warning, pinned by test ---------------------------------
//
// One string, because the whole feature turns on it being said the same way every
// time: the file plus its passphrase moves an identity, Attendo will never back it
// up, and it must be treated as a secret. CommunityIdentityBackupGuardTest pins
// that it exists and reaches the screen.

internal val IDENTITY_FILE_WARNING: String =
    "Highly confidential. Anyone with this file and its passphrase can move everything " +
        "you have reported and your reputation to another phone. Treat it like a password. " +
        "Attendo never includes it in any backup or sends it automatically. If you lose " +
        "both the file and passphrase, Attendo can't recover them."

internal val IDENTITY_FILE_CONFIRM_EXPORT: String =
    "Choose a passphrase to encrypt the file. Its single-use transfer code expires in " +
        "3 days. Your name and email aren't included.\n\n$IDENTITY_FILE_WARNING"

internal val IDENTITY_FILE_CONFIRM_IMPORT: String =
    "This moves your reporting identity, reports, polls and reputation to this phone.\n\n" +
        "The old phone has 24 hours to cancel. Community activity on that phone also " +
        "cancels the move. After the waiting period, import the same file again within " +
        "24 hours to finish.\n\n" +
        "Attendo never merges two identities. If this phone has Community history, the " +
        "import stops. You can choose to replace its identity in a separate confirmation. " +
        "Replacement permanently deletes its history."

/**
 * The destructive confirmation, pinned by test. Shown only after the server has
 * refused a claim with `identity_not_fresh` — this phone holds a community history
 * of its own, and the only way forward is deleting it. The copy must state the
 * deletion plainly (permanent, unrecoverable, everything the identity made) and
 * just as plainly when it happens: not now, only when the move completes.
 */
internal val IDENTITY_FILE_CONFIRM_REPLACE: String =
    "Attendo can never merge two identities. Replacing this phone's identity deletes it " +
        "for good.\n\n" +
        "Every report, poll, vote and verification, the reputation it earned and its " +
        "transfer history are permanently erased from Attendo's servers. This cannot be " +
        "undone. The data cannot be recovered.\n\n" +
        "Nothing is deleted straight away. The old phone has a 24-hour window to cancel " +
        "the move. Community actions on this phone pause while you wait. Using this phone " +
        "doesn't cancel the move. Reports are saved and sent once the move is resolved.\n\n" +
        "Deletion happens only when the move completes. If it is cancelled or expires, " +
        "this phone keeps its identity and all its history."

/**
 * Reporting identity backup — the transfer twin of [BackupScreen], and deliberately
 * not part of it.
 *
 * The attendance backup carries a semester's marks. This file carries *who filed
 * them* under community: the anonymous identity itself, which is why everything
 * about it is slower and louder here. Both directions get a full-screen warning
 * before anything happens; export asks for a passphrase twice; import never
 * touches the passphrase until a file is in hand; and every outcome — the 24-hour
 * veto window, the old phone's cancellation rights, the refusal to merge two
 * identities — is said in the words the server's state machine actually means.
 *
 * All file access is through Android's picker (SAF): the app holds no storage
 * permission and never sees a path, and the file never lives in app storage a
 * backup could scoop up.
 */
@Composable
fun ReportingIdentityScreen(
    onBack: () -> Unit,
    viewModel: ReportingIdentityViewModel = viewModel(factory = ReportingIdentityViewModel.Factory),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()

    // The status this screen shows is a moving target: the other phone can approve,
    // cancel, or let the 24-hour window pass at any moment, and none of it sends a
    // push. The banner must be true the moment the screen is looked at, so every
    // resume asks the server where things stand — the "navigate away and come back"
    // the two-device test needed just to see a banner update was this refresh missing.
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        viewModel.refreshStatus()
        viewModel.startStatusPolling()
    }
    // ...and true *while* it is looked at: a claim can arrive, and a decision can
    // land, with this screen sitting open the whole time. The poll is the screen's
    // foreground span and nothing longer — paused means stopped, and the resume
    // above covers the return.
    LifecycleEventEffect(Lifecycle.Event.ON_PAUSE) {
        viewModel.stopStatusPolling()
    }

    // Where the picked file is waiting for its passphrase. Set by the picker
    // callbacks, consumed by the passphrase dialog's confirm — the passphrase is
    // turned into a CharArray at the moment of the call and never stored.
    var passphraseFor by remember { mutableStateOf<PassphraseRequest?>(null) }

    // The two warning dialogs. They sit *before* the pickers on purpose: the
    // warning is about what choosing a file means, so it is asked before the
    // system picker is on screen, not after the student has already committed to
    // a location.
    var confirmExport by remember { mutableStateOf(false) }
    var confirmImport by remember { mutableStateOf(false) }

    // "Let it move now" is the one action here that gives the identity away
    // immediately, so it is asked about once more — the same patience the
    // automatic-backup toggle gets in BackupScreen.
    var confirmApprove by remember { mutableStateOf(false) }
    var confirmStartFresh by remember { mutableStateOf(false) }

    val saveAtid = rememberLauncherForActivityResult(
        ActivityResultContracts.CreateDocument(AtidCodec.MIME_TYPE),
    ) { target -> if (target != null) passphraseFor = PassphraseRequest.Export(target) }

    val openAtid = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenDocument(),
    ) { source -> if (source != null) passphraseFor = PassphraseRequest.Import(source) }

    val listState = rememberLazyListState()
    val scrolled by remember { derivedStateOf { listState.canScrollBackward } }

    Column(Modifier.fillMaxSize()) {
        AttendoTopBar(
            title = "Reporting identity",
            subtitle = "Move or restore your anonymous reporting ID",
            onBack = onBack,
            showDivider = scrolled,
        )

        IdentityContent(
            state = state,
            listState = listState,
            onRetryStatus = viewModel::refreshStatus,
            onExport = { confirmExport = true },
            onImport = { confirmImport = true },
            onKeep = viewModel::abort,
            onLetItMove = { confirmApprove = true },
            onStartFresh = { confirmStartFresh = true },
        )
    }

    if (confirmExport) {
        AlertDialog(
            onDismissRequest = { confirmExport = false },
            containerColor = MaterialTheme.colorScheme.surface,
            title = { Text("Export an identity file?") },
            text = {
                Text(
                    IDENTITY_FILE_CONFIRM_EXPORT,
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    confirmExport = false
                    saveAtid.launch(AtidCodec.suggestedFileName(LocalDate.now()))
                }) { Text("Continue") }
            },
            dismissButton = {
                TextButton(onClick = { confirmExport = false }) { Text("Cancel") }
            },
        )
    }

    if (confirmImport) {
        AlertDialog(
            onDismissRequest = { confirmImport = false },
            containerColor = MaterialTheme.colorScheme.surface,
            title = { Text("Import an identity file?") },
            text = {
                Text(
                    IDENTITY_FILE_CONFIRM_IMPORT,
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    confirmImport = false
                    openAtid.launch(IDENTITY_MIME_TYPES)
                }) { Text("Continue") }
            },
            dismissButton = {
                TextButton(onClick = { confirmImport = false }) { Text("Cancel") }
            },
        )
    }

    val request = passphraseFor
    if (request != null) {
        PassphraseDialog(
            exporting = request is PassphraseRequest.Export,
            onConfirm = { passphrase ->
                passphraseFor = null
                when (request) {
                    is PassphraseRequest.Export ->
                        viewModel.exportTo(request.target, passphrase)
                    is PassphraseRequest.Import ->
                        viewModel.importFrom(request.source, passphrase)
                    is PassphraseRequest.Replace ->
                        viewModel.confirmReplaceFrom(request.source, passphrase)
                }
            },
            onCancel = { passphraseFor = null },
        )
    }

    // The destructive confirmation. It appears only after the server refused a
    // claim with identity_not_fresh, and it is the one place on this screen where
    // "yes" deletes something permanently. Confirming re-asks for the file's
    // passphrase (the first one was wiped after the refused claim) — the file is
    // read and the replacement claim made only after both steps.
    state.pendingReplacement?.let { source ->
        AlertDialog(
            onDismissRequest = viewModel::cancelReplacement,
            containerColor = MaterialTheme.colorScheme.surface,
            title = { Text("Replace this phone's identity?") },
            text = {
                Text(
                    IDENTITY_FILE_CONFIRM_REPLACE,
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    passphraseFor = PassphraseRequest.Replace(source)
                }) { Text("Delete and replace") }
            },
            dismissButton = {
                TextButton(onClick = viewModel::cancelReplacement) {
                    Text("Keep this phone's identity")
                }
            },
        )
    }

    if (confirmApprove) {
        AlertDialog(
            onDismissRequest = { confirmApprove = false },
            containerColor = MaterialTheme.colorScheme.surface,
            title = { Text("Move this identity now?") },
            text = {
                Text(
                    "The identity and its reports move immediately. This phone can no longer " +
                        "report, vote or create polls with that identity. Attendance, courses " +
                        "and backups stay unchanged. You can't undo the move. To move it back, " +
                        "export a new identity file on the other phone and import it here.",
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    confirmApprove = false
                    viewModel.approve()
                }) { Text("Move now") }
            },
            dismissButton = {
                TextButton(onClick = { confirmApprove = false }) { Text("Not yet") }
            },
        )
    }

    if (confirmStartFresh) {
        AlertDialog(
            onDismissRequest = { confirmStartFresh = false },
            containerColor = MaterialTheme.colorScheme.surface,
            title = { Text("Start a fresh reporting identity?") },
            text = {
                Text(
                    "This signs out the moved identity and creates a new, empty identity for " +
                        "future reports. The old identity stays on the other phone. Your " +
                        "attendance and courses stay unchanged.",
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    confirmStartFresh = false
                    viewModel.startFresh()
                }) { Text("Start fresh") }
            },
            dismissButton = {
                TextButton(onClick = { confirmStartFresh = false }) { Text("Not now") }
            },
        )
    }

    state.working?.let { label ->
        AlertDialog(
            onDismissRequest = {},
            containerColor = MaterialTheme.colorScheme.surface,
            text = {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator(Modifier.size(20.dp))
                    Spacer(Modifier.width(12.dp))
                    Text(label, style = MaterialTheme.typography.bodyMedium)
                }
            },
            confirmButton = {},
        )
    }

    state.notice?.let { notice ->
        AlertDialog(
            onDismissRequest = viewModel::dismissNotice,
            containerColor = MaterialTheme.colorScheme.surface,
            title = { Text(notice.title) },
            text = {
                Column(
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(notice.message, style = MaterialTheme.typography.bodyMedium)
                    notice.hint?.let { hint ->
                        Text(
                            hint,
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = viewModel::dismissNotice) { Text("OK") }
            },
        )
    }
}

/** A picked file waiting for the passphrase that will finish its journey. */
private sealed interface PassphraseRequest {
    /** An export target the student created — the passphrase is being chosen now. */
    data class Export(val target: Uri) : PassphraseRequest

    /** A picked identity file — the passphrase is the one set at its export. */
    data class Import(val source: Uri) : PassphraseRequest

    /**
     * The destructive path: the same picked file, read again after the student
     * confirmed the replacement. The passphrase the first attempt used was already
     * wiped, so it is asked for once more before the file is re-opened.
     */
    data class Replace(val source: Uri) : PassphraseRequest
}

@Composable
private fun IdentityContent(
    state: ReportingIdentityUiState,
    listState: LazyListState,
    onRetryStatus: () -> Unit,
    onExport: () -> Unit,
    onImport: () -> Unit,
    onKeep: () -> Unit,
    onLetItMove: () -> Unit,
    onStartFresh: () -> Unit,
) {
    LazyColumn(
        state = listState,
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 32.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // The two states that outrank everything else this screen can say. Ordered
        // superseded first: an identity that has already moved makes the pending
        // banner's question moot.
        if (!state.available) {
            item {
                GroupedTonalCard {
                    Text(
                        text = "Identity transfers are unavailable in this version of Attendo.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(16.dp),
                    )
                }
            }
        } else if (state.linkedAccount) {
            item {
                GroupedTonalCard {
                    Text(
                        text = "You're signed in with GitHub. Your reporting identity, reports, " +
                            "polls and reputation follow your GitHub login automatically across " +
                            "phones. You don't need an .atid file.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(16.dp),
                    )
                }
            }
        } else {
            if (state.superseded) {
                item { SectionLabel("This identity has moved") }
                item {
                    TonalAlertBanner(
                        accentColor = MaterialTheme.colorScheme.error,
                        containerColor = MaterialTheme.colorScheme.errorContainer,
                        contentColor = MaterialTheme.colorScheme.onErrorContainer,
                    ) {
                        Text(
                            text = "Your identity, reports and polls moved to another phone. " +
                                "You can no longer report, vote or create polls with that " +
                                "identity here.",
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                }
                item {
                    GroupedTonalCard {
                        Column(
                            modifier = Modifier.padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Text(
                                text = "You can't undo this move. To move the identity back, " +
                                    "export it on the other phone and import it here. The " +
                                    "identity leaves that phone and brings its latest reports " +
                                    "with it. You can also start fresh below. Your other data " +
                                    "stays unchanged.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            AttendoPrimaryButton(onClick = onStartFresh, modifier = Modifier.fillMaxWidth()) {
                                Text("Start fresh")
                            }
                        }
                    }
                }
            } else if (state.transferPending) {
                item { SectionLabel("Approve or cancel a transfer") }
                item {
                    TonalAlertBanner(
                        accentColor = MaterialTheme.colorScheme.error,
                        containerColor = MaterialTheme.colorScheme.errorContainer,
                        contentColor = MaterialTheme.colorScheme.onErrorContainer,
                    ) {
                        Text(
                            text = "Another phone requested your reporting identity. If you " +
                                "didn't request this, choose \"Keep it on this phone\". " +
                                "Otherwise, you can approve the move now.",
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                }
                item {
                    GroupedTonalCard {
                        Column(
                            modifier = Modifier.padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            state.transferClaimDeadline?.let { deadline ->
                                DeadlineLine(
                                    lead = "Nothing moves without your answer until",
                                    deadline = deadline,
                                    tail = "After that, the other phone can finish without approval.",
                                    serverNow = state.serverNow,
                                )
                            }
                            AttendoPrimaryButton(onClick = onKeep, modifier = Modifier.fillMaxWidth()) {
                                Text("Keep it on this phone")
                            }
                            AttendoSecondaryButton(onClick = onLetItMove, modifier = Modifier.fillMaxWidth()) {
                                Text("Let it move now")
                            }
                        }
                    }
                }
            } else if (state.transferArmed) {
                item { SectionLabel("Active export code") }
                item {
                    GroupedTonalCard {
                        Column(
                            modifier = Modifier.padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            val expiryNote = state.transferArmedExpiresAt?.let {
                                " It expires ${it.localLabel()}."
                            }.orEmpty()
                            Text(
                                text = "An unused identity export code is active.$expiryNote " +
                                    "Cancel it if you lost the file or want to export a new one.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            AttendoSecondaryButton(onClick = onKeep, modifier = Modifier.fillMaxWidth()) {
                                Text("Cancel unused export code")
                            }
                        }
                    }
                }
            } else if (state.loaded && !state.statusKnown) {
                item {
                    TonalAlertBanner(
                        accentColor = MaterialTheme.colorScheme.error,
                        containerColor = MaterialTheme.colorScheme.errorContainer,
                        contentColor = MaterialTheme.colorScheme.onErrorContainer,
                    ) {
                        Text(
                            text = "Couldn't reach the server to check the transfer.",
                            style = MaterialTheme.typography.bodySmall,
                        )
                        TextButton(onClick = onRetryStatus) { Text("Try again") }
                    }
                }
            }

            // This phone as the claimant: it reached for an identity file, the claim
            // was accepted, and the 24-hour window is running on the old phone. It
            // can be true at the same time as a pending banner above only in the
            // sense that both describe different grants; normally it stands alone.
            // Frozen here means one-way-paused: unlike the owner side, using this
            // phone does NOT cancel the move.
            if (state.claimPending) {
                item { SectionLabel("Waiting for the old phone") }
                item {
                    val isReplace = state.claimReplacesIdentity
                    TonalAlertBanner(
                        accentColor = if (isReplace) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                        containerColor = if (isReplace) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.surfaceVariant,
                        contentColor = if (isReplace) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onSurface,
                    ) {
                        Text(
                            text = if (isReplace) {
                                "Replacement is pending. The old phone can still cancel. " +
                                    "Community actions here are paused. Reports are saved and " +
                                    "sent when the transfer is resolved. Using this phone won't " +
                                    "cancel the move. If the transfer completes, this phone's " +
                                    "previous identity, reports and reputation are permanently " +
                                    "deleted. If it is cancelled or expires, all existing " +
                                    "history stays intact."
                            } else {
                                "Transfer requested. The old phone can still cancel. " +
                                    "Community actions here are paused. Reports are saved and " +
                                    "sent when the transfer is resolved."
                            },
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                }
                state.claimDeadline?.let { deadline ->
                    item {
                        GroupedTonalCard {
                            Column(
                                modifier = Modifier.padding(16.dp),
                                verticalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                DeadlineLine(
                                    lead = "The old phone can cancel until",
                                    deadline = deadline,
                                    tail = "Then import the same file again within 24 hours to finish.",
                                    serverNow = state.serverNow,
                                )
                                AttendoSecondaryButton(onClick = onKeep, modifier = Modifier.fillMaxWidth()) {
                                    Text("Cancel transfer")
                                }
                            }
                        }
                    }
                }
                if (state.claimDeadline == null) {
                    item {
                        GroupedTonalCard {
                            Column(modifier = Modifier.padding(16.dp)) {
                                AttendoSecondaryButton(onClick = onKeep, modifier = Modifier.fillMaxWidth()) {
                                    Text("Cancel transfer")
                                }
                            }
                        }
                    }
                }
            }

            item {
                TonalAlertBanner(
                    accentColor = MaterialTheme.colorScheme.error,
                    containerColor = MaterialTheme.colorScheme.errorContainer,
                    contentColor = MaterialTheme.colorScheme.onErrorContainer,
                ) {
                    Text(
                        text = IDENTITY_FILE_WARNING,
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }

            item {
                SectionHeaderWithInfo(
                    title = "Export",
                    explanation = "Choose a passphrase and save an encrypted .atid file. Each " +
                        "code works once and expires in 3 days. Export again for a new code. " +
                        "Limit of 3 files per day.",
                )
            }
            item {
                GroupedTonalCard {
                    Column(modifier = Modifier.padding(16.dp)) {
                        AttendoPrimaryButton(onClick = onExport, modifier = Modifier.fillMaxWidth()) {
                            Text("Export identity file")
                        }
                    }
                }
            }

            item {
                SectionHeaderWithInfo(
                    title = "Import",
                    explanation = "Open the .atid file and enter its passphrase. The old phone " +
                        "has 24 hours to cancel. Import the same file again after the wait to finish.",
                )
            }
            item {
                GroupedTonalCard {
                    Column(modifier = Modifier.padding(16.dp)) {
                        AttendoSecondaryButton(onClick = onImport, modifier = Modifier.fillMaxWidth()) {
                            Text("Import identity file")
                        }
                    }
                }
            }

            item {
                SectionHeaderWithInfo(
                    title = "What this file is",
                    explanation = "Your anonymous ID owns your reports, polls and reputation. An " +
                        "encrypted .atid file moves them to another phone. Regular backups " +
                        "exclude the ID. Attendo never sends the file automatically or keeps a " +
                        "separate copy. If you use GitHub, sign in on the new phone instead.",
                )
            }

            item {
                SectionHeaderWithInfo(
                    title = "If this phone is lost",
                    explanation = "Import your .atid file on the new phone. Wait 24 hours, then " +
                        "import the same file again. The lost phone can cancel during the wait. " +
                        "Once the move completes, its old identity stops working.",
                )
            }
        }
    }
}

/**
 * A pending window's end, said as the moment it happens with a live countdown
 * beside it — the two-device test's "waiting out the 24 hours" made concrete.
 * The countdown ticks every second on its own, as hours:minutes:seconds (the
 * status poll only re-renders when something changes, so a static "23 hours
 * from now" would silently go stale on a screen left open — and a minute-level
 * "23 h 5 m" looked frozen for most of every minute, which read as broken);
 * the moment itself is the server's deadline, never a locally counted-up
 * guess, so a phone opened late still reads the truth.
 */
@Composable
private fun DeadlineLine(
    lead: String,
    deadline: Instant,
    tail: String,
    serverNow: Instant? = null,
) {
    val anchorNano = remember(deadline, serverNow) { System.nanoTime() }
    var nowMs by remember(deadline, serverNow) {
        mutableLongStateOf(serverNow?.toEpochMilli() ?: System.currentTimeMillis())
    }
    LaunchedEffect(deadline, serverNow) {
        while (true) {
            delay(1_000)
            nowMs = if (serverNow != null) {
                val elapsedNanos = (System.nanoTime() - anchorNano).coerceAtLeast(0L)
                serverNow.plusNanos(elapsedNanos).toEpochMilli()
            } else {
                System.currentTimeMillis()
            }
        }
    }
    val remaining = Duration.between(Instant.ofEpochMilli(nowMs), deadline)
    val countdown = when {
        remaining.isNegative -> "that time has passed"
        else -> {
            @Suppress("NewApi")
            val h = remaining.toHours()
            @Suppress("NewApi")
            val m = remaining.toMinutesPart()
            @Suppress("NewApi")
            val s = remaining.toSecondsPart()
            String.format("%d:%02d:%02d left", h, m, s)
        }
    }
    Text(
        text = "$lead ${deadline.localLabel()} ($countdown). $tail",
        style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

/**
 * The passphrase step. Export asks twice (a mistyped passphrase locks the identity
 * file forever — there is no recovery); import asks once, because the passphrase
 * already exists and this is only its check.
 *
 * The value lives in Compose state as a String for as long as the dialog is up, and
 * is turned into a CharArray at the moment of the call — the repository wipes that
 * array when it is done, and the dialog's state dies with the dialog.
 *
 * Each field carries an explicit Paste button. The keyboard's long-press paste works
 * too, but it is the one input path that varies by keyboard: some IMEs hide the
 * paste affordance in password-transformed fields, and a passphrase this dialog is
 * asking for usually exists somewhere copyable (a password manager, a note sent to
 * oneself). Paste *replaces* the field — a passphrase is pasted whole or not at all
 * — and trims the clipboard's text, because a copied note's trailing newline would
 * otherwise become part of the passphrase invisibly.
 */
@Composable
private fun PassphraseDialog(
    exporting: Boolean,
    onConfirm: (CharArray) -> Unit,
    onCancel: () -> Unit,
) {
    var passphrase by rememberSaveable { mutableStateOf("") }
    var repeat by rememberSaveable { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }

    AlertDialog(
        onDismissRequest = onCancel,
        containerColor = MaterialTheme.colorScheme.surface,
        title = { Text(if (exporting) "Choose a passphrase" else "The file's passphrase") },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                PassphraseField(
                    label = "Passphrase",
                    value = passphrase,
                    onChange = {
                        passphrase = it
                        error = null
                    },
                    onPasteNothing = { error = "Nothing to paste" },
                )
                if (exporting) {
                    PassphraseField(
                        label = "Confirm passphrase",
                        value = repeat,
                        onChange = {
                            repeat = it
                            error = null
                        },
                        onPasteNothing = { error = "Nothing to paste" },
                    )
                }
                error?.let { line ->
                    Text(
                        text = line,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error,
                    )
                }
                Text(
                    text = if (exporting) {
                        "Use at least $MIN_PASSPHRASE characters and choose a passphrase only " +
                            "you know. Anyone with the file and passphrase can start a transfer. " +
                            "The old phone has 24 hours to cancel. A lost passphrase can't be " +
                            "recovered or used to reopen the file."
                    } else {
                        "Enter the passphrase used to export this file."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        },
        confirmButton = {
            TextButton(onClick = {
                when {
                    exporting && (
                        passphrase.length < MIN_PASSPHRASE ||
                            passphrase.trim().let { it.codePointCount(0, it.length) < MIN_PASSPHRASE }
                        ) ->
                        error = "At least $MIN_PASSPHRASE characters"
                    exporting && passphrase != repeat ->
                        error = "Passphrases don't match"
                    !exporting && passphrase.isEmpty() ->
                        error = "Enter the passphrase"
                    else -> {
                        val chars = passphrase.toCharArray()
                        // The dialog's own copy goes blank before the call: nothing in
                        // this screen outlives the confirm button's frame.
                        passphrase = ""
                        repeat = ""
                        onConfirm(chars)
                    }
                }
            }) { Text(if (exporting) "Encrypt and save" else "Open file") }
        },
        dismissButton = {
            TextButton(onClick = {
                passphrase = ""
                repeat = ""
                onCancel()
            }) { Text("Cancel") }
        },
    )
}

/** One passphrase field: masked input, and a Paste button that always works. */
@Composable
private fun PassphraseField(
    label: String,
    value: String,
    onChange: (String) -> Unit,
    onPasteNothing: () -> Unit,
) {
    val clipboard = LocalClipboardManager.current
    Column {
        OutlinedTextField(
            value = value,
            onValueChange = onChange,
            label = { Text(label) },
            singleLine = true,
            visualTransformation = PasswordVisualTransformation(),
            modifier = Modifier.fillMaxWidth(),
        )
        TextButton(
            onClick = {
                val text = clipboard.getText()?.text?.trimEnd('\r', '\n')
                if (text.isNullOrEmpty()) onPasteNothing() else onChange(text)
            },
            modifier = Modifier.align(Alignment.End),
        ) { Text("Paste") }
    }
}
