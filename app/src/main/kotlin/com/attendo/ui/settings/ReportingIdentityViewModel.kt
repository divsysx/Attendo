package com.attendo.ui.settings

import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.attendo.data.account.AccountState
import com.attendo.data.community.CommunityRepository
import com.attendo.data.community.PendingMoveMemory
import com.attendo.data.community.RemoteReportApi
import com.attendo.ui.container
import com.attendo.ui.localLabel
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * Something to tell the student once an operation has finished — the same shape as
 * [BackupNotice]: a line, whether it was good news, and what to do next when there
 * is something to do.
 */
data class IdentityNotice(
    val title: String,
    val message: String,
    val ok: Boolean,
    val hint: String? = null,
)

data class ReportingIdentityUiState(
    /** True once the opening status check has finished (or been skipped: no endpoint). */
    val loaded: Boolean = false,
    /** False on a build without credentials — nothing on this screen can run. */
    val available: Boolean = false,
    /** True when signed in with GitHub — accounts sync identity automatically without .atid files. */
    val linkedAccount: Boolean = false,
    /** The status check answered. False means unreachable: no claim either way is made. */
    val statusKnown: Boolean = false,
    /** Latest server clock anchor for deadline countdowns. */
    val serverNow: java.time.Instant? = null,
    /** This identity has moved to another phone; every community write is refused. */
    val superseded: Boolean = false,
    /** An unclaimed export code is currently active within its 3-day window. */
    val transferArmed: Boolean = false,
    val transferArmedExpiresAt: java.time.Instant? = null,
    /** Another phone has claimed this identity and the 24-hour window is running. */
    val transferPending: Boolean = false,
    /**
     * This phone has claimed ANOTHER identity and the window is running: it is
     * the claimant. When [claimReplacesIdentity] is true the claim is a
     * replacement — this phone's own community history will be hard-deleted if
     * the move completes, and its community writes are frozen server-side
     * until the window resolves.
     */
    val claimPending: Boolean = false,
    val claimReplacesIdentity: Boolean = false,
    /**
     * When the pending window ends, when there is one — [transferClaimDeadline]
     * for the owner (the other phone's claim on this identity),
     * [claimDeadline] for the claimant (this phone's claim on another). Null
     * when nothing is waiting or the server predates 0019; the screens fall
     * back to saying "24 hours" without pinning it to a moment.
     */
    val transferClaimDeadline: java.time.Instant? = null,
    val claimDeadline: java.time.Instant? = null,
    /** The one long operation in flight, if any — shown as a non-dismissible dialog. */
    val working: String? = null,
    val notice: IdentityNotice? = null,
    /**
     * The file whose identity this phone was refused (identity_not_fresh), parked
     * while the destructive confirmation is on screen. Non-null means "the replace
     * dialog is open" — it holds a content Uri (not a secret), and is cleared on
     * confirm or cancel. The passphrase is never kept: the dialog asks again.
     */
    val pendingReplacement: Uri? = null,
) {
    val busy: Boolean get() = working != null
}

/**
 * The Reporting identity screen's pace — the transfer twin of [BackupViewModel].
 *
 * Everything here goes through [CommunityRepository]; this class is only the order
 * things happen in and the words the outcomes get. The passphrase never enters
 * state: it travels from the dialog straight into the repository call as a
 * CharArray, which the repository wipes when it is done. No transfer code, token
 * or passphrase is ever held here, logged here, or put in a notice.
 */
class ReportingIdentityViewModel(
    private val repository: CommunityRepository,
    available: Boolean,
    private val accountState: StateFlow<AccountState>? = null,
) : ViewModel() {

    private val _state = MutableStateFlow(
        ReportingIdentityUiState(
            available = available,
            linkedAccount = accountState?.value is AccountState.Linked,
        ),
    )
    val state: StateFlow<ReportingIdentityUiState> = _state.asStateFlow()

    init {
        accountState?.let { accounts ->
            viewModelScope.launch {
                accounts.collect { account ->
                    _state.update { it.copy(linkedAccount = account is AccountState.Linked) }
                }
            }
        }
        refreshStatus()
    }

    /**
     * Asks the server where this identity stands. Null (unreachable) is kept distinct
     * from false: "unknown" must never render as "no move pending" — the pending claim
     * and the superseded state are exactly the things worth being unsure about out loud.
     *
     * A refresh can also *witness a move resolve*: the other phone decides the question
     * this screen is staring at, and without this the banner would simply vanish
     * (the gap the two-device test hit — "went out and came back, the waiting banner
     * was gone and nothing said what happened"). So when a remembered wait comes back
     * resolved, the refresh says which way it went. The memory is the repository's
     * [com.attendo.data.community.PendingMoveMemory], not this class's fields, on
     * purpose: this ViewModel dies with its screen, and a move that resolves while
     * nobody is looking has to still be news to the next one.
     */
    fun refreshStatus() = refreshStatus(reportTransitions = true)

    private fun refreshStatus(reportTransitions: Boolean) {
        if (!_state.value.available) {
            _state.update { it.copy(loaded = true) }
            return
        }
        // One check in flight at a time: the poll, a resume and a retry can land on
        // the same moment, and a second overlapping answer adds nothing but a race
        // over which state update lands last.
        if (statusJob?.isActive == true) return
        statusJob = viewModelScope.launch {
            // Read before the status call: the call consumes the memory when the
            // wait is over, and the pair is what a resolution is made of.
            val remembered = repository.pendingMoveMemory()
            val status = runCatching { repository.identityStatus() }.getOrNull()
            _state.update { before ->
                val resolved = if (reportTransitions) {
                    resolvedMoveNotice(remembered, status)
                } else {
                    null
                }
                before.copy(
                    loaded = true,
                    statusKnown = status != null,
                    serverNow = status?.serverNow ?: before.serverNow,
                    superseded = status?.superseded == true,
                    transferArmed = status?.transferArmed == true,
                    transferArmedExpiresAt = status?.transferArmedExpiresAt,
                    transferPending = status?.transferPending == true,
                    claimPending = status?.claimPending == true,
                    claimReplacesIdentity = status?.claimReplacesIdentity == true,
                    transferClaimDeadline = status?.transferClaimDeadline,
                    claimDeadline = status?.claimDeadline,
                    notice = resolved ?: before.notice,
                )
            }
        }
    }

    /**
     * The notice for a move that resolved between two status checks — the outcome the
     * other phone decided, arriving with nobody on this phone having pressed anything.
     *
     * The owner's side is unambiguous: `superseded` is the server's own record of
     * which way the grant went. The claimant's side has no flag for it, so the same
     * read's report ids carry the answer: a completed move re-parents the moved
     * identity's rows to this uid, a cancelled one leaves this uid's rows untouched
     * (this uid is frozen or kept fresh for exactly as long as the claim waits, so
     * its own set cannot move underneath the comparison).
     *
     * Only fires on a *remembered* wait resolving: a check that never saw a wait is
     * not news, and neither is a check whose outcome the student just decided on
     * this screen ([refreshStatus] is called quietly from those paths, because their
     * own notices own the moment).
     */
    private fun resolvedMoveNotice(
        remembered: PendingMoveMemory.Pending?,
        after: RemoteReportApi.IdentityStatus?,
    ): IdentityNotice? {
        if (after == null || remembered == null) return null

        if (!remembered.claimant && !after.transferPending) {
            return if (after.superseded) {
                IdentityNotice(
                    title = "The identity has moved",
                    message = "The other phone completed the transfer. Your reports now belong " +
                        "there, and this phone can no longer report with that identity. You " +
                        "can't undo this. To move it back, export a new file there and import " +
                        "it here. The identity then leaves that phone. Or start fresh below.",
                    ok = true,
                )
            } else {
                IdentityNotice(
                    title = "Transfer ended",
                    message = "The transfer was cancelled or expired. Your identity is " +
                        "unchanged. The original transfer file no longer works.",
                    ok = true,
                )
            }
        }

        if (remembered.claimant && !after.claimPending) {
            return if (after.reportIds != remembered.reportIds) {
                IdentityNotice(
                    title = "The move completed",
                    message = "The old phone approved the transfer. Your identity, reports and " +
                        "polls are now here. The old phone can no longer report with this identity.",
                    ok = true,
                )
            } else {
                val cancelledMessage = when (after.lastClaimAbortReason) {
                    "claimant_activity" ->
                        "Community activity interrupted the pending transfer before it finished. " +
                            "This phone's identity is unchanged. Export a new identity file on " +
                            "the old phone to try again."
                    "account_linked" ->
                        "One of the phones signed in with GitHub, so the anonymous transfer " +
                            "was cancelled. Sign in with the same GitHub login instead."
                    "expired_unfinalized" ->
                        "The 24-hour completion window after the wait expired before the file " +
                            "was imported again. Export a new identity file on the old phone to " +
                            "try again."
                    else ->
                        "The transfer was cancelled or expired. This phone's identity " +
                            "is unchanged. Export a new file on the old phone to try again."
                }
                IdentityNotice(
                    title = "The move was cancelled",
                    message = cancelledMessage,
                    ok = true,
                )
            }
        }

        return null
    }

    // ---- the live screen ----------------------------------------------------

    /**
     * How often a foregrounded screen re-asks the server where the identity stands.
     * The move's other half is decided by a person on another phone, and nothing
     * pushes to this one — polling while the screen is actually looked at is the
     * only way "A move is waiting on you" appears without leaving and returning.
     * Ten seconds reads as instant next to a human on the other end, and costs one
     * lightweight read on a screen nobody leaves open for long.
     */
    private var statusJob: Job? = null
    private var pollingJob: Job? = null

    /** Begins the foreground poll. Paired with [stopStatusPolling] on every pause. */
    fun startStatusPolling() {
        stopStatusPolling()
        pollingJob = viewModelScope.launch {
            while (isActive) {
                delay(STATUS_POLL_INTERVAL_MS)
                refreshStatus()
            }
        }
    }

    /** Ends the foreground poll; the resume refresh covers the return. */
    fun stopStatusPolling() {
        pollingJob?.cancel()
        pollingJob = null
    }

    // ---- export -------------------------------------------------------------

    /** Writes the identity file to the document the student created in the picker. */
    fun exportTo(target: Uri, passphrase: CharArray) {
        if (_state.value.busy) return
        _state.update { it.copy(working = WORKING_EXPORT, notice = null) }
        viewModelScope.launch {
            val notice = when (val result = repository.exportIdentityBackup(target, passphrase)) {
                is CommunityRepository.AtidExportResult.Exported -> IdentityNotice(
                    title = "Identity file saved",
                    message = "This file and its passphrase can move your identity, reports, " +
                        "polls and reputation to another phone. The code works once and " +
                        "expires ${result.expiresAt.localLabel()}.",
                    ok = true,
                    hint = "Store the file and passphrase separately, away from this phone. " +
                        "Export again if the code expires.",
                )

                is CommunityRepository.AtidExportResult.Refused -> IdentityNotice(
                    title = "Export failed",
                    message = exportRefusalLine(result.code),
                    ok = false,
                )

                CommunityRepository.AtidExportResult.WriteFailed -> IdentityNotice(
                    title = "Export failed",
                    message = "Couldn't save the file.",
                    ok = false,
                    hint = "Choose another location or check available storage.",
                )

                CommunityRepository.AtidExportResult.Unreachable -> IdentityNotice(
                    title = "Export failed",
                    message = "Couldn't reach the server. Nothing changed.",
                    ok = false,
                    hint = "Check your connection and try again.",
                )
            }
            _state.update { it.copy(working = null, notice = notice) }
        }
    }

    // ---- import -------------------------------------------------------------

    /**
     * Claims the identity an identity file authorises. The passphrase is consumed
     * here — wrong or right, it never survives the call.
     *
     * When the server answers `identity_not_fresh` (this phone has its own
     * community history) the outcome is not a dead end: [pendingReplacement] is
     * set and the screen offers the destructive confirmation. The file's
     * passphrase was already wiped, so confirming asks for it again — the
     * replacement claim re-reads the same file.
     */
    fun importFrom(source: Uri, passphrase: CharArray) {
        if (_state.value.busy) return
        _state.update { it.copy(working = WORKING_IMPORT, notice = null) }
        viewModelScope.launch {
            val result = repository.importIdentityBackup(source, passphrase)
            handleImportResult(result, source)
        }
    }

    /**
     * The destructive path, confirmed. [source] is the same file the refused
     * claim came from; this call re-reads it and claims WITH replacement, which
     * the server will hard-delete this phone's identity for when the move
     * completes. Until then nothing is deleted: the 24-hour window still runs,
     * writes are frozen (server-side) but the outbox and history are preserved.
     */
    fun confirmReplaceFrom(source: Uri, passphrase: CharArray) {
        if (_state.value.busy) return
        _state.update {
            it.copy(working = WORKING_IMPORT, notice = null, pendingReplacement = null)
        }
        viewModelScope.launch {
            val result = repository.importIdentityBackup(source, passphrase, replaceClaimant = true)
            handleImportResult(result, source, confirmedReplacement = true)
        }
    }

    /** The student backed out of the destructive dialog — nothing moves. */
    fun cancelReplacement() {
        _state.update { it.copy(pendingReplacement = null) }
    }

    private fun handleImportResult(
        result: CommunityRepository.AtidImportResult,
        source: Uri,
        confirmedReplacement: Boolean = false,
    ) {
        val notice = when (result) {
            is CommunityRepository.AtidImportResult.Claimed -> {
                if (result.replaceClaimant) {
                    IdentityNotice(
                        title = "Replacement pending",
                        message = "The old phone can cancel until ${result.claimDeadline.localLabel()}. " +
                            "Community actions here are paused. Using this phone won't cancel " +
                            "the move. Nothing is deleted until the replacement completes.",
                        ok = true,
                        hint = "Import the same file again within 24 hours after the deadline. " +
                            "If the transfer is cancelled or expires, your existing history " +
                            "stays unchanged.",
                    )
                } else {
                    IdentityNotice(
                        title = "Transfer pending",
                        message = "The old phone can cancel until ${result.claimDeadline.localLabel()}. " +
                            "Community actions here are paused. Reports are saved and sent " +
                            "when the transfer is resolved.",
                        ok = true,
                        hint = "Import the same file again within 24 hours after the deadline to finish.",
                    )
                }
            }

            is CommunityRepository.AtidImportResult.Completed -> {
                if (result.replaced) {
                    IdentityNotice(
                        title = "Reporting identity replaced",
                        message = "Your transferred identity, reports, polls and reputation are " +
                            "now here. Attendo permanently deleted this phone's previous " +
                            "identity and its history from the server. They can't be recovered.",
                        ok = true,
                    )
                } else {
                    IdentityNotice(
                        title = "Reporting identity restored",
                        message = "Your reports, polls and reputation are now here. The old " +
                            "phone can no longer use this identity.",
                        ok = true,
                    )
                }
            }

            CommunityRepository.AtidImportResult.WrongPassphrase -> IdentityNotice(
                title = "Couldn't unlock the file",
                message = "The passphrase may be wrong or the file may be damaged. Nothing changed.",
                ok = false,
                hint = "Try again or export a new file from the original phone.",
            )

            CommunityRepository.AtidImportResult.NotAnAtidFile -> IdentityNotice(
                title = "Not an identity file",
                message = "Choose an identity file exported by Attendo.",
                ok = false,
                hint = "Export an .atid file from Settings → Reporting identity.",
            )

            is CommunityRepository.AtidImportResult.UnsupportedVersion -> IdentityNotice(
                title = "Newer version required",
                message = "This version of Attendo can't read file format ${result.version}.",
                ok = false,
                hint = "Update Attendo or export again using the same app version.",
            )

            CommunityRepository.AtidImportResult.Corrupt -> IdentityNotice(
                title = "This file is damaged",
                message = "The file couldn't be verified. Nothing changed.",
                ok = false,
            )

            CommunityRepository.AtidImportResult.Unreadable -> IdentityNotice(
                title = "Couldn't open the file",
                message = "Nothing changed.",
                ok = false,
            )

            is CommunityRepository.AtidImportResult.Refused -> {
                if (result.code == "identity_not_fresh" &&
                    !confirmedReplacement &&
                    !_state.value.superseded
                ) {
                    _state.update { it.copy(pendingReplacement = source) }
                    null
                } else if (result.code == "identity_not_fresh") {
                    IdentityNotice(
                        title = "This phone's identity already moved",
                        message = "The previous identity moved to another phone and can't be " +
                            "replaced here. Start fresh below, then import the same file again.",
                        ok = false,
                        hint = "Starting fresh won't delete the transferred history. This " +
                            "phone's old identity is already gone from the server.",
                    )
                } else {
                    IdentityNotice(
                        title = "The move was refused",
                        message = claimRefusalLine(result.code),
                        ok = false,
                    )
                }
            }

            CommunityRepository.AtidImportResult.Unreachable -> IdentityNotice(
                title = "Couldn't reach the server",
                message = "Nothing changed.",
                ok = false,
                hint = "Check your connection and try again.",
            )
        }
        _state.update { it.copy(working = null, notice = notice) }
        // Both claim outcomes change where this install stands — re-check so the
        // banner below the top bar is true as soon as the dialog closes. Quietly:
        // the notice above already tells this story, and the refresh's own
        // transition notice exists for outcomes nobody on this screen caused.
        refreshStatus(reportTransitions = false)
    }

    // ---- the pending window -------------------------------------------------

    /** The owner's "let it move now" — completes the pending transfer immediately. */
    fun approve() {
        if (_state.value.busy) return
        _state.update { it.copy(working = WORKING_DECIDING, notice = null) }
        repository.approveIdentityTransfer { result -> onDecided(result, approved = true) }
    }

    /** The owner's "keep it here" — kills the pending transfer. */
    fun abort() {
        if (_state.value.busy) return
        _state.update { it.copy(working = WORKING_DECIDING, notice = null) }
        repository.abortIdentityTransfer { result -> onDecided(result, approved = false) }
    }

    private fun onDecided(result: RemoteReportApi.TransferResult, approved: Boolean) {
        val notice = when (result) {
            is RemoteReportApi.TransferResult.Completed -> IdentityNotice(
                title = "The identity has moved",
                message = "Your reports now belong to the other phone. You can no longer " +
                    "report with that identity here. You can't undo the transfer. To move " +
                    "it back, export it there and import it here. The identity then leaves " +
                    "that phone. Or start fresh here.",
                ok = true,
            )

            is RemoteReportApi.TransferResult.Aborted -> IdentityNotice(
                title = "The move was cancelled",
                message = "Your identity stays here. The transfer file no longer works.",
                ok = true,
            )

            is RemoteReportApi.TransferResult.Rejected -> IdentityNotice(
                title = "Couldn't complete the transfer",
                message = transferDecisionFailureLine(result.code),
                ok = false,
            )

            RemoteReportApi.TransferResult.Unreachable -> IdentityNotice(
                title = "Couldn't reach the server",
                message = "Nothing changed. The transfer still needs your decision.",
                ok = false,
                hint = "Check your connection and try again.",
            )

            else -> IdentityNotice(
                title = "Unexpected server response",
                message = "Nothing changed.",
                ok = false,
            )
        }
        _state.update { it.copy(working = null, notice = notice) }
        // An approve supersedes this install; an abort clears the pending flag. Either
        // way the banner must not survive on stale information. Quietly, for the same
        // reason as the import path: the notice above is the story of this decision.
        refreshStatus(reportTransitions = false)
    }

    // ---- superseded ---------------------------------------------------------

    /**
     * "Start fresh", confirmed. The old identity is dead server-side; this signs it
     * out, clears its local rows, and mints a new anonymous identity with no history.
     */
    fun startFresh() {
        if (_state.value.busy) return
        _state.update { it.copy(working = WORKING_FRESH, notice = null) }
        viewModelScope.launch {
            val ok = runCatching { repository.startFreshIdentity() }.getOrDefault(false)
            _state.update {
                it.copy(
                    working = null,
                    notice = if (ok) {
                        IdentityNotice(
                            title = "Starting fresh",
                            message = "Future reports will use this phone's new, empty identity.",
                            ok = true,
                        )
                    } else {
                        IdentityNotice(
                            title = "Couldn't start fresh",
                            message = "The old identity was signed out. Couldn't create a new one yet.",
                            ok = false,
                            hint = "Check your connection and try again.",
                        )
                    },
                )
            }
            refreshStatus()
        }
    }

    fun dismissNotice() = _state.update { it.copy(notice = null) }

    companion object {
        private const val WORKING_EXPORT = "Encrypting and saving…"
        private const val WORKING_IMPORT = "Opening the file and requesting a transfer…"
        private const val WORKING_DECIDING = "Sending your decision…"
        private const val WORKING_FRESH = "Creating a new identity…"

        /** See [startStatusPolling] for why this exists and why it is this long. */
        private const val STATUS_POLL_INTERVAL_MS = 10_000L

        val Factory: ViewModelProvider.Factory = viewModelFactory {
            initializer {
                val app = container
                ReportingIdentityViewModel(
                    repository = app.community,
                    available = app.communityClient != null,
                    accountState = app.accountManager?.state,
                )
            }
        }
    }
}

// ---- words -------------------------------------------------------------------

/**
 * The server's refusal of an export, said as a student would say it — the transfer
 * twin of [reportFailureLine]. An unknown code from a newer server still shows as
 * itself, exactly as the community lines do.
 */
internal fun exportRefusalLine(code: String): String = when (code) {
    "nothing_to_transfer" ->
        "No Community history to transfer yet. File a report before exporting."
    "rate_limited" ->
        "You've reached the daily limit of 3 identity files. Try again later."
    "transfer_already_pending" ->
        "A transfer is pending. Approve or cancel it above first."
    "identity_superseded" ->
        "This identity moved to another phone. Export it there."
    "account_uses_sign_in" ->
        "You're signed in with GitHub. Use the same GitHub login on the other phone. " +
            "You don't need an identity file."
    "not_authenticated" -> "You're signed out. Reopen the app and try again."
    else -> "The server refused ($code)."
}

/** The server's refusal of a claim — every state the transfer can be in that isn't a win. */
internal fun claimRefusalLine(code: String): String = when (code) {
    "invalid_code" ->
        "The transfer code is invalid or the file is damaged."
    "transfer_unknown" ->
        "Transfer code not found. It may have expired. Export a new file on the old phone."
    "transfer_used" ->
        "This code has already been used. Export a new file on the phone that holds the identity."
    "transfer_aborted" ->
        "This transfer was cancelled. Export a new file on the old phone to try again."
    "transfer_expired" ->
        "This code expired. Codes last 3 days. Export a new file on the old phone."
    "transfer_self" ->
        "This identity is already on this phone."
    "transfer_in_progress" ->
        "Another phone has claimed this transfer. Each code works on one phone only."
    "identity_not_fresh" ->
        "This phone already has Community history. Identities can't be merged. Use a phone " +
            "without Community history, or back up your attendance before clearing this " +
            "phone's data."
    "nothing_to_replace" ->
        "No Community history remains here. Import the file again without replacing an identity."
    "identity_superseded" ->
        "This identity moved to another phone. Choose Start fresh above."
    "transfer_not_ready" ->
        "No pending transfer for this file. It may have completed or been cancelled."
    "account_uses_sign_in" ->
        "You're signed in with GitHub. Use the same GitHub login on the other phone. " +
            "You don't need an identity file."
    "not_authenticated" -> "You're signed out. Reopen the app and try again."
    else -> "The server refused ($code)."
}

/** The server's refusal of an approve/abort — both are owner decisions on a live grant. */
internal fun transferDecisionFailureLine(code: String): String = when (code) {
    "no_pending_transfer" ->
        "No pending transfer or active export code was found. It may have already been " +
            "cancelled or expired."
    "transfer_not_ready" ->
        "No transfer is pending. It may have completed, expired or been cancelled. " +
            "Check the status above."
    "account_uses_sign_in" ->
        "You're signed in with GitHub. Use the same GitHub login on the other phone. " +
            "You don't need an identity file."
    "not_authenticated" -> "You're signed out. Reopen the app and try again."
    else -> "The server refused ($code)."
}
