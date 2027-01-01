package com.attendo.ui.rooms

import com.attendo.core.model.TimeGrid
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.attendo.core.data.Glossary
import com.attendo.core.engine.BookingGroup
import com.attendo.core.engine.RoomAvailability
import com.attendo.core.model.RoomBooking
import com.attendo.ui.community.CommunityStatusRow
import com.attendo.ui.community.CommunityUiState
import com.attendo.ui.community.CommunityViewModel
import com.attendo.ui.community.ObservationCard
import com.attendo.ui.community.PendingReportCard
import com.attendo.ui.community.PollCard
import com.attendo.ui.community.PollErrorLine
import com.attendo.ui.community.PollSheet
import com.attendo.ui.community.ReportContext
import com.attendo.ui.community.ReportSheet
import com.attendo.ui.community.rememberPollClock
import com.attendo.ui.community.rememberSnapshotClock
import com.attendo.ui.components.AttendoSecondaryButton
import com.attendo.ui.components.AttendoTopBar
import com.attendo.ui.components.GroupedTonalCard
import com.attendo.ui.components.InternalRowDivider
import com.attendo.ui.components.LoadingPane
import com.attendo.ui.components.SectionHeaderWithInfo
import com.attendo.ui.components.SectionLabel
import com.attendo.ui.fullLabel
import com.attendo.ui.hours
import com.attendo.ui.shortLabel
import com.attendo.ui.theme.CodeRailStyle
import com.attendo.ui.theme.bands
import java.time.DayOfWeek

/**
 * One room's week: when it is free, and who has it when it is not.
 *
 * The list screen answers "where can I sit now"; this answers "when is 204 ever free",
 * which is the question behind booking a room for a group or finding somewhere to work
 * every Tuesday afternoon.
 */
@Composable
fun RoomDetailScreen(
    room: String,
    onBack: () -> Unit,
    viewModel: RoomDetailViewModel = viewModel(factory = RoomDetailViewModel.factory(room)),
    // The app-level shared instance: this screen updates live — Realtime's nudge
    // refreshes the shared state while the room is on top.
    communityViewModel: CommunityViewModel,
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val community by communityViewModel.state.collectAsStateWithLifecycle()
    var reportOpen by remember { mutableStateOf(false) }
    var askOpen by remember { mutableStateOf(false) }
    val listState = rememberLazyListState()
    val scrolled by remember {
        derivedStateOf {
            listState.firstVisibleItemIndex > 0 || listState.firstVisibleItemScrollOffset > 0
        }
    }

    LaunchedEffect(Unit) { communityViewModel.onShown() }

    Column(Modifier.fillMaxSize()) {
        AttendoTopBar(
            title = roomTitle(state.room),
            subtitle = nowLine(state),
            onBack = onBack,
            showDivider = scrolled,
        )

        if (!state.loaded) {
            LoadingPane()
        } else if (state.semesterEnded) {
            RoomEndNotice(state.nonTeachingReason)
        } else {
            RoomWeekList(
                state = state,
                community = community,
                listState = listState,
                onVerify = communityViewModel::verify,
                onVote = communityViewModel::vote,
                onCommunityRetry = communityViewModel::refresh,
                onUndoReport = { communityViewModel.undoReport(it) },
                onWithdrawReport = { communityViewModel.withdrawReport(it) },
                onUndoPoll = { communityViewModel.undoPoll(it) },
                onWithdrawPoll = { communityViewModel.withdrawPoll(it) },
                onRetryReport = communityViewModel::retryNow,
                onForgetReport = communityViewModel::forget,
                onReport = { reportOpen = true },
                onAsk = { askOpen = true },
            )
        }
    }

    if (reportOpen && community.available) {
        ReportSheet(
            context = ReportContext(room = room),
            onSubmit = { kind, payload, note, _, observationType, targetStartHour ->
                communityViewModel.submit(
                    kind = kind,
                    context = ReportContext(room = room),
                    payload = payload,
                    note = note,
                    observationType = observationType,
                    targetStartHour = targetStartHour,
                )
            },
            onDismiss = { reportOpen = false },
            now = communityViewModel::anchoredNow,
        )
    }

    // The poll composer shares the report's context — the room in the title bar — and
    // nothing else: a poll is not a report and never enters the outbox.
    if (askOpen && community.available) {
        PollSheet(
            context = ReportContext(room = room),
            onSubmit = { question, options, startHour, onResult ->
                communityViewModel.createPoll(
                    context = ReportContext(room = room),
                    question = question,
                    options = options,
                    startHour = startHour,
                    onDone = onResult,
                )
            },
            onDismiss = { askOpen = false },
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun RoomWeekList(
    state: RoomDetailUiState,
    community: CommunityUiState,
    listState: LazyListState,
    onVerify: (String, Boolean) -> Unit,
    onVote: (String, Int) -> Unit,
    onCommunityRetry: () -> Unit,
    onUndoReport: (String) -> Unit,
    onWithdrawReport: (String) -> Unit,
    onUndoPoll: (String) -> Unit,
    onWithdrawPoll: (String) -> Unit,
    onRetryReport: (String) -> Unit,
    onForgetReport: (String) -> Unit,
    onReport: () -> Unit,
    onAsk: () -> Unit,
) {
    val pollClock = rememberPollClock(community)
    val snapshotClock = rememberSnapshotClock(community)
    val todayBusyHours = remember(state.today, state.week, state.isNonTeachingToday) {
        if (state.isNonTeachingToday) {
            emptySet()
        } else {
            state.bookingsOn(state.today).flatMap { it.occupiedHours }.toSet()
        }
    }

    LazyColumn(
        state = listState,
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 32.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item(key = "summary") {
            GroupedTonalCard {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = if (state.isNeverBooked) {
                            "No bookings this week."
                        } else {
                            "${hours(state.freeHoursThisWeek)} free this week."
                        },
                        style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    if (!state.isNonTeachingToday && state.today in state.days) {
                        SectionHeaderWithInfo(
                            title = "Today",
                            explanation = ROOM_TIMELINE_EXPLANATION,
                            extraContent = { RoomTimelineLegend() },
                        )
                        RoomTimelineStrip(
                            busyHours = todayBusyHours,
                            activeHour = if (state.statusNow != null) {
                                java.time.LocalTime.now(java.time.ZoneId.of("Asia/Kolkata")).hour.takeIf(TimeGrid::isValidStartHour)
                            } else {
                                null
                            },
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Text(
                                text = "8 AM",
                                style = MaterialTheme.typography.labelSmall.copy(fontFeatureSettings = "tnum"),
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Text(
                                text = "6 PM",
                                style = MaterialTheme.typography.labelSmall.copy(fontFeatureSettings = "tnum"),
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            }
        }

        if (community.available) {
            if (community.status != CommunityUiState.Status.FRESH) {
                item(key = "community-status") {
                    CommunityStatusRow(
                        status = community.status,
                        onRetry = onCommunityRetry,
                    )
                }
            }
            if (community.forRoom(state.room).isNotEmpty()) {
                items(
                    community.forRoom(state.room),
                    key = { "community-${it.id}" },
                ) { observation ->
                    ObservationCard(
                        observation = observation,
                        serverNow = snapshotClock,
                        verifiable = community.isVerifiable(observation),
                        onVerify = { verdict -> onVerify(observation.id, verdict) },
                        own = community.ownReport(observation),
                        onUndo = onUndoReport,
                        onWithdraw = onWithdrawReport,
                    )
                }
            }

            community.unsentForRoom(state.room).forEach { report ->
                item(key = "outbox-${report.idempotencyKey}") {
                    PendingReportCard(
                        report = report,
                        onRetry = { onRetryReport(report.idempotencyKey) },
                        onForget = { onForgetReport(report.idempotencyKey) },
                    )
                }
            }

            community.pollsForRoom(state.room, pollClock).forEach { poll ->
                item(key = "poll-${poll.id}") {
                    PollCard(
                        poll = poll,
                        pollClock = pollClock,
                        onVote = onVote,
                        own = community.ownPoll(poll),
                        onUndo = onUndoPoll,
                        onWithdraw = onWithdrawPoll,
                    )
                }
            }
            item(key = "poll-error") { PollErrorLine(community.pollError) }
            item(key = "community-actions") {
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    AttendoSecondaryButton(onClick = onReport) {
                        Text("Report room status")
                    }
                    TextButton(onClick = onAsk) {
                        Icon(Icons.Filled.Add, contentDescription = null)
                        Spacer(Modifier.width(6.dp))
                        Text("Ask a poll")
                    }
                }
            }
        }

        state.days.forEach { day ->
            item(key = "day-$day") {
                DayBlock(
                    day = day,
                    isToday = day == state.today,
                    freeLabel = freeLabel(state.freeOn(day).map { it.label }),
                    bookings = state.bookingsOn(day),
                    subjects = state.subjects,
                )
            }
        }

        item(key = "footer") {
            Text(
                text = "Timetable hours are 8 AM to 6 PM, Monday to " +
                    "${state.days.lastOrNull()?.fullLabel() ?: "Friday"}. Outside these " +
                    "hours, rooms have no scheduled bookings and may be closed.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(top = 4.dp),
            )
        }
    }
}

@Composable
private fun DayBlock(
    day: DayOfWeek,
    isToday: Boolean,
    freeLabel: String,
    bookings: List<RoomBooking>,
    subjects: Glossary,
) {
    // Joint classes are one class in a room even though the grid prints one row per
    // cohort, so they are folded before anything is drawn.
    val groups = remember(bookings) { RoomAvailability.groupBookings(bookings) }

    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        SectionLabel(if (isToday) "${day.fullLabel()} · today" else day.fullLabel())
        GroupedTonalCard {
            Text(
                text = freeLabel,
                style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                color = if (groups.isEmpty()) bands.fullFg else MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
            )
            groups.forEach { group ->
                InternalRowDivider()
                BookingRow(group = group, subjects = subjects)
            }
        }
    }
}

@Composable
private fun BookingRow(
    group: BookingGroup,
    subjects: Glossary,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(
            text = group.booking.slotLabel,
            style = CodeRailStyle,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.widthIn(min = 64.dp),
        )
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = group.booking.label,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurface,
            )
            Text(
                text = subjects.nameOf(group.booking.subject),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurface,
            )
            Text(
                text = group.subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

/** "Room 204", but "Basement Lab" — the timetable names some rooms and numbers others. */
private fun roomTitle(room: String): String =
    if (room.isBlank()) "Room" else if (room.toIntOrNull() != null) "Room $room" else room

/** The top bar's second line: the room's state right now, or where the week resumes. */
private fun nowLine(state: RoomDetailUiState): String? = when {
    !state.loaded || state.semesterEnded -> null
    // The calendar's veto, said out loud: no "Now:" and no "Nothing until …" may follow
    // it, because both would be the weekly grid answering for a day it cannot see.
    state.isNonTeachingToday ->
        "Not a teaching day" +
            (state.nonTeachingReason.takeIf { it.isNotBlank() }?.let { ". $it" } ?: "")
    state.statusNow != null -> "Now: ${state.statusNow.summary.replaceFirstChar(Char::lowercase)}"
    state.nextSlot != null -> "Next booking · ${state.nextSlot.dayOfWeek.shortLabel()}, " +
        state.nextSlot.slotLabel
    // A teaching day with no teaching day after it: naming a "next" slot would point at
    // a date outside the term. Saying nothing is the honest line.
    else -> null
}

/** "Free 9–11 AM · 1–2 PM", or the honest answer when there is none. */
private fun freeLabel(runs: List<String>): String =
    if (runs.isEmpty()) "Booked all day" else "Free ${runs.joinToString(" · ")}"
