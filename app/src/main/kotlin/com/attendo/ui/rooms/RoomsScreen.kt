package com.attendo.ui.rooms

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.attendo.core.data.Glossary
import com.attendo.core.engine.RoomStatus
import com.attendo.core.engine.SlotQuery
import com.attendo.core.model.TimeGrid
import com.attendo.ui.AttendoIcons
import com.attendo.ui.community.CommunityStatusRow
import com.attendo.ui.community.CommunityUiState
import com.attendo.ui.community.CommunityViewModel
import com.attendo.ui.community.RoomCommunityCard
import com.attendo.ui.components.AttendoTopBar
import com.attendo.ui.components.ChipChoice
import com.attendo.ui.components.EmptyState
import com.attendo.ui.components.GroupedTonalCard
import com.attendo.ui.components.InternalRowDivider
import com.attendo.ui.components.LoadingPane
import com.attendo.ui.components.SectionHeaderWithInfo
import com.attendo.ui.components.SectionLabel
import com.attendo.ui.components.rememberEditableText
import com.attendo.ui.fullLabel
import com.attendo.ui.hours
import com.attendo.ui.rooms
import com.attendo.ui.shortLabel
import com.attendo.ui.theme.LocalIsDarkTheme
import com.attendo.ui.theme.LocalReducedMotion
import com.attendo.ui.theme.bands
import java.time.DayOfWeek

/**
 * The second tab: which rooms are free.
 *
 * Opens on the hour it currently is, because that is the question being asked when the tab
 * is opened at all — "somewhere to sit for the next hour". The day and hour chips are there
 * for the other question, planning ahead to a free slot tomorrow.
 */
@Composable
fun RoomsScreen(
    onOpenRoom: (String) -> Unit,
    onOpenSettings: () -> Unit,
    viewModel: RoomsViewModel = viewModel(factory = RoomsViewModel.Factory),
    // The app-level shared instance, passed in: one state and one Realtime channel
    // for every community surface.
    communityViewModel: CommunityViewModel,
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val community by communityViewModel.state.collectAsStateWithLifecycle()
    val listState = rememberLazyListState()
    val scrolled by remember {
        derivedStateOf {
            listState.firstVisibleItemIndex > 0 || listState.firstVisibleItemScrollOffset > 0
        }
    }

    LaunchedEffect(Unit) { communityViewModel.onShown() }

    Column(Modifier.fillMaxSize()) {
        AttendoTopBar(
            title = "Rooms",
            subtitle = state.query?.let { slotHeading(it, state.isLive) },
            showDivider = scrolled,
            // The same gear the Attendance tab has: Settings is where the term shape,
            // backups and "My community" live, and a student who lives on the Rooms
            // tab should not have to change tabs to reach any of it.
            actions = {
                IconButton(onClick = onOpenSettings) {
                    Icon(Icons.Filled.Settings, contentDescription = "Settings")
                }
            },
        )

        when {
            !state.loaded -> LoadingPane()

            !state.hasTimetable -> EmptyState(
                icon = AttendoIcons.MeetingRoom,
                title = "No timetable",
                body = "The bundled timetable holds no bookings, so there is nothing to say " +
                    "about rooms.",
            )

            else -> RoomsContent(
                state = state,
                community = community,
                listState = listState,
                onCommunityRetry = communityViewModel::refresh,
                onDay = viewModel::setDay,
                onHour = viewModel::setHour,
                onNow = viewModel::now,
                onFilter = viewModel::setFilter,
                onOpenRoom = onOpenRoom,
            )
        }
    }
}

@Composable
private fun RoomsContent(
    state: RoomsUiState,
    community: CommunityUiState,
    listState: LazyListState,
    onCommunityRetry: () -> Unit,
    onDay: (DayOfWeek) -> Unit,
    onHour: (Int) -> Unit,
    onNow: () -> Unit,
    onFilter: (String) -> Unit,
    onOpenRoom: (String) -> Unit,
) {
    // The search box's text and caret, held here rather than read back out of
    // [RoomsUiState.filter] — see [rememberEditableText] for why every field in the app is
    // written this way. Hoisted above the LazyColumn as well as out of the ViewModel: the
    // list disposes items that scroll out of view, and the caret would go with the row that
    // draws it.
    var search by rememberEditableText(state.filter)
    val showLiveCommunity = (state.isLive || state.isRightNow) && community.available
    val liveCommunityRooms = remember(showLiveCommunity, community.roomSummaries) {
        if (showLiveCommunity) community.roomSummaries.map { it.room }.toSet() else emptySet()
    }
    val activeHour = state.query?.startHour

    LazyColumn(
        state = listState,
        modifier = Modifier
            .fillMaxSize()
            .imePadding(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 32.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // Every item is keyed. Without keys a `LazyColumn` identifies its items by index, so
        // the conditional rows below shifted the index of everything after them as they came
        // and went — recreating the search field, and losing its focus, on an edit that had
        // nothing to do with it.
        item(key = "days") {
            ChipChoice(
                options = state.days,
                selected = state.query?.dayOfWeek,
                label = { it.shortLabel() },
                onSelect = onDay,
            )
        }
        item(key = "hours") {
            ChipChoice(
                options = TimeGrid.startHours,
                selected = state.query?.startHour,
                label = ::hourChip,
                onSelect = onHour,
            )
        }

        // The button belongs to a view the student navigated to; the default view — even
        // opened outside teaching hours, when there is no live slot for it to equal — is
        // already "now" and offering a way back to where they are would be noise.
        if (!state.isRightNow) {
            item(key = "now") {
                TextButton(onClick = onNow) {
                    Icon(AttendoIcons.Schedule, contentDescription = null)
                    Spacer(Modifier.width(8.dp))
                    Text("Back to now")
                }
            }
        }

        item(key = "search") {
            OutlinedTextField(
                value = search,
                onValueChange = { edit ->
                    // Applied here first, so the field is never waiting on anything.
                    search = edit
                    onFilter(edit.text)
                },
                label = { Text("Find a room") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
        }

        if (state.isFiltered && state.matchCount == 0 && !state.isNonTeachingDay) {
            item(key = "no-match") {
                Text(
                    text = "No room called \"${state.filter}\". The timetable names " +
                        "${rooms(state.roomCount)}.",
                    style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }

        if (state.isNonTeachingDay) {
            item(key = "non-teaching") {
                // "today" on the right-now view (live or not — a Sunday afternoon is still
                // today), the picked date otherwise — the state is about whichever day the
                // query names, and the copy says which.
                val whenLine = if (state.isRightNow) "today"
                else state.queryDate?.let { "on ${it.shortLabel()}" } ?: "then"
                GroupedTonalCard {
                    Text(
                        text = "Not a teaching day. ${state.nonTeachingReason}. " +
                            "No rooms are in use $whenLine.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(16.dp),
                    )
                }
            }
        } else {
            if (state.free.isNotEmpty()) {
                item(key = "free-label") {
                    SectionHeaderWithInfo(
                        title = "Free · ${state.free.size}",
                        explanation = ROOM_TIMELINE_EXPLANATION,
                        extraContent = { RoomTimelineLegend() },
                    )
                }
                item(key = "free-card") {
                    GroupedTonalCard {
                        state.free.forEachIndexed { index, status ->
                            if (index > 0) InternalRowDivider()
                            FreeRoomRow(
                                status = status,
                                busyHours = state.dayBusyHoursByRoom[status.room].orEmpty(),
                                activeHour = activeHour,
                                hasLiveCommunity = status.room in liveCommunityRooms,
                                onClick = { onOpenRoom(status.room) },
                            )
                        }
                    }
                }
            } else if (!state.isFiltered) {
                item(key = "all-busy") {
                    GroupedTonalCard {
                        Text(
                            text = "Every room is in use this hour.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(16.dp),
                        )
                    }
                }
            }

            // Busy rooms are inside this branch on purpose: on a non-teaching day the
            // weekly grid still holds that day-of-week's bookings, and rendering them
            // under a "not a teaching day" line would say classes run on a day the
            // calendar says they do not.
            if (state.busy.isNotEmpty()) {
                item(key = "busy-label") {
                    if (state.free.isEmpty()) {
                        SectionHeaderWithInfo(
                            title = "In use · ${state.busy.size}",
                            explanation = ROOM_TIMELINE_EXPLANATION,
                            extraContent = { RoomTimelineLegend() },
                            modifier = Modifier.padding(top = 4.dp),
                        )
                    } else {
                        SectionLabel("In use · ${state.busy.size}", Modifier.padding(top = 4.dp))
                    }
                }
                item(key = "busy-card") {
                    GroupedTonalCard {
                        state.busy.forEachIndexed { index, status ->
                            if (index > 0) InternalRowDivider()
                            BusyRoomRow(
                                status = status,
                                subjects = state.subjects,
                                busyHours = state.dayBusyHoursByRoom[status.room].orEmpty(),
                                activeHour = activeHour,
                                hasLiveCommunity = status.room in liveCommunityRooms,
                                onClick = { onOpenRoom(status.room) },
                            )
                        }
                    }
                }
            }
        }

        // The community section: what other students say about these rooms right now.
        // Only on a view that *is* now — the right-now view in any form (a live slot, an
        // after-hours hour, a holiday with an extra class running in it) or a picked slot
        // that happens to be the live one.
        if ((state.isLive || state.isRightNow) && community.available) {
            if (community.status != CommunityUiState.Status.FRESH) {
                item(key = "community-status") {
                    CommunityStatusRow(status = community.status, onRetry = onCommunityRetry)
                }
            }
            if (community.roomSummaries.isNotEmpty()) {
                item(key = "community-label") {
                    SectionLabel(
                        "Students report",
                        Modifier.padding(top = 4.dp),
                    )
                }
                items(community.roomSummaries, key = { "community-${it.room}" }) { summary ->
                    RoomCommunityCard(
                        summary = summary,
                        serverNow = community.serverNow,
                        own = community.hasOwnReport(summary),
                        onClick = { onOpenRoom(summary.room) },
                    )
                }
            }
        }
    }
}

@Composable
private fun FreeRoomRow(
    status: RoomStatus,
    busyHours: Set<Int>,
    activeHour: Int?,
    hasLiveCommunity: Boolean,
    onClick: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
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
                    text = status.room,
                    style = MaterialTheme.typography.titleMedium,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (hasLiveCommunity) {
                    LiveCommunityDot()
                }
            }
            Text(
                text = status.summary,
                style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                color = bands.fullFg,
            )
        }
        RoomTimelineStrip(
            busyHours = busyHours,
            activeHour = activeHour,
        )
    }
}

@Composable
private fun BusyRoomRow(
    status: RoomStatus,
    subjects: Glossary,
    busyHours: Set<Int>,
    activeHour: Int?,
    hasLiveCommunity: Boolean,
    onClick: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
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
                    text = status.room,
                    style = MaterialTheme.typography.titleSmall,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (hasLiveCommunity) {
                    LiveCommunityDot()
                }
            }
            Text(
                text = status.summary,
                style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        // Two groups here is a genuine clash in the printed grid, not a joint class —
        // those have already been folded into one line.
        status.groups.forEach { group ->
            Text(
                text = "${group.booking.label} · ${subjects.nameOf(group.booking.subject)}",
                style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                color = MaterialTheme.colorScheme.onSurface,
            )
            Text(
                text = group.subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        Spacer(Modifier.height(2.dp))
        RoomTimelineStrip(
            busyHours = busyHours,
            activeHour = activeHour,
        )
    }
}

internal const val ROOM_TIMELINE_EXPLANATION: String =
    "Each block is one hour from 9 AM to 6 PM."

/** Tiny 3-swatch visual key shown inside the `ⓘ` explanation panel for [RoomTimelineStrip]. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun RoomTimelineLegend(modifier: Modifier = Modifier) {
    val isDark = LocalIsDarkTheme.current
    val freeFill = bands.fullFg.copy(alpha = if (isDark) 0.40f else 0.28f)
    val freeBorder = bands.fullFg.copy(alpha = 0.45f)
    val bookedFill = MaterialTheme.colorScheme.surfaceVariant
    val bookedBorder = MaterialTheme.colorScheme.outlineVariant
    val selectedOutline = MaterialTheme.colorScheme.primary

    FlowRow(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        LegendKeyItem(label = "Free") {
            Box(
                modifier = Modifier
                    .width(18.dp)
                    .height(10.dp)
                    .clip(RoundedCornerShape(4.dp))
                    .background(freeFill)
                    .border(0.5.dp, freeBorder, RoundedCornerShape(4.dp)),
            )
        }
        LegendKeyItem(label = "Booked") {
            Box(
                modifier = Modifier
                    .width(18.dp)
                    .height(10.dp)
                    .clip(RoundedCornerShape(4.dp))
                    .background(bookedFill)
                    .border(0.5.dp, bookedBorder, RoundedCornerShape(4.dp)),
            )
        }
        LegendKeyItem(label = "Selected hour") {
            Box(
                modifier = Modifier
                    .width(18.dp)
                    .height(10.dp)
                    .clip(RoundedCornerShape(4.dp))
                    .border(1.5.dp, selectedOutline, RoundedCornerShape(4.dp)),
            )
        }
    }
}

@Composable
private fun LegendKeyItem(
    label: String,
    swatch: @Composable () -> Unit,
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        swatch()
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

/**
 * 9-hour (`9–18`) Room Radar Timeline Strip.
 *
 * Each rounded capsule (`10.dp` tall) represents one teaching hour from 9 AM to 6 PM:
 * green = free, muted grey = booked (with subtle diagonal hairline for greyscale legibility),
 * and the queried [activeHour] is framed with a crisp `1.5.dp` rounded outline in `primary`.
 */
@Composable
internal fun RoomTimelineStrip(
    busyHours: Set<Int>,
    activeHour: Int?,
    modifier: Modifier = Modifier,
) {
    val isDark = LocalIsDarkTheme.current
    val freeColor = bands.fullFg.copy(alpha = if (isDark) 0.40f else 0.28f)
    val freeBorder = bands.fullFg.copy(alpha = 0.45f)
    val bookedColor = MaterialTheme.colorScheme.surfaceVariant
    val bookedStroke = MaterialTheme.colorScheme.outlineVariant
    val selectedOutline = MaterialTheme.colorScheme.primary
    val slotHours = TimeGrid.startHours
    val freeCount = slotHours.count { it !in busyHours }

    Canvas(
        modifier = modifier
            .fillMaxWidth()
            .height(14.dp)
            .semantics {
                contentDescription = "Day schedule 9 AM to 6 PM, $freeCount of ${hours(slotHours.size)} free"
            },
    ) {
        val count = slotHours.size
        if (count == 0) return@Canvas
        val gap = 4.dp.toPx()
        val ringPad = 1.dp.toPx()
        val segmentWidth = ((size.width - ringPad * 2 - gap * (count - 1)) / count).coerceAtLeast(2f)
        val barHeight = 10.dp.toPx().coerceAtMost(size.height - ringPad * 2)
        val barTop = (size.height - barHeight) / 2f
        val capsuleRadius = CornerRadius(4.dp.toPx(), 4.dp.toPx())
        val ringRadius = CornerRadius(5.dp.toPx(), 5.dp.toPx())
        val subtleBorder = Stroke(width = 0.5.dp.toPx())
        val activeRing = Stroke(width = 1.5.dp.toPx())

        slotHours.forEachIndexed { index, hour ->
            val left = ringPad + index * (segmentWidth + gap)
            val isBusy = hour in busyHours
            drawRoundRect(
                color = if (isBusy) bookedColor else freeColor,
                topLeft = Offset(left, barTop),
                size = Size(segmentWidth, barHeight),
                cornerRadius = capsuleRadius,
            )
            drawRoundRect(
                color = if (isBusy) bookedStroke else freeBorder,
                topLeft = Offset(left, barTop),
                size = Size(segmentWidth, barHeight),
                cornerRadius = capsuleRadius,
                style = subtleBorder,
            )
            if (isBusy) {
                // Subtle diagonal hairline inside booked capsules for greyscale distinction.
                drawLine(
                    color = bookedStroke,
                    start = Offset(left + 3.dp.toPx(), barTop + barHeight - 2.dp.toPx()),
                    end = Offset(left + segmentWidth - 3.dp.toPx(), barTop + 2.dp.toPx()),
                    strokeWidth = 0.9.dp.toPx(),
                )
            }
            if (hour == activeHour) {
                drawRoundRect(
                    color = selectedOutline,
                    topLeft = Offset(left - ringPad, barTop - ringPad),
                    size = Size(segmentWidth + ringPad * 2, barHeight + ringPad * 2),
                    cornerRadius = ringRadius,
                    style = activeRing,
                )
            }
        }
    }
}

/** Subtle live-report indicator dot, automatically static under [LocalReducedMotion]. */
@Composable
private fun LiveCommunityDot() {
    val reducedMotion = LocalReducedMotion.current
    val alpha = if (reducedMotion) {
        1f
    } else {
        val transition = rememberInfiniteTransition(label = "liveCommunityDot")
        val animated by transition.animateFloat(
            initialValue = 0.45f,
            targetValue = 1f,
            animationSpec = infiniteRepeatable(
                animation = tween(1200, easing = FastOutSlowInEasing),
                repeatMode = RepeatMode.Reverse,
            ),
            label = "liveCommunityDotAlpha",
        )
        animated
    }
    Box(
        modifier = Modifier
            .size(7.dp)
            .alpha(alpha)
            .clip(CircleShape)
            .background(bands.pendingFg)
            .semantics { contentDescription = "Live student report" },
    )
}

/** "Thursday, 1–2 PM" — or the same with "now" said out loud. */
private fun slotHeading(query: SlotQuery, isLive: Boolean): String {
    val slot = "${query.dayOfWeek.fullLabel()}, ${query.slotLabel}"
    return if (isLive) "$slot · now" else slot
}

/**
 * "9", "12", "1" — the chip row reads like the printed timetable's header, where the
 * meridiem is never repeated either.
 */
private fun hourChip(hour: Int): String = ((hour % 12).takeIf { it != 0 } ?: 12).toString()
