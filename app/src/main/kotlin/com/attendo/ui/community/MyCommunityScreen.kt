package com.attendo.ui.community

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.attendo.ui.components.AttendoTopBar
import com.attendo.ui.components.GroupedTonalCard
import com.attendo.ui.components.InternalRowDivider
import com.attendo.ui.components.LoadingPane
import com.attendo.ui.components.SectionHeaderWithInfo
import com.attendo.ui.components.SectionLabel

/**
 * The student's own community activity: every report they filed and every poll they
 * asked, with the actions that belong to an owner — undo, withdraw, retry, remove.
 */
@Composable
fun MyCommunityScreen(
    onBack: () -> Unit,
    communityViewModel: CommunityViewModel,
) {
    val community by communityViewModel.state.collectAsStateWithLifecycle()
    val listState = rememberLazyListState()
    val scrolled by remember {
        derivedStateOf {
            listState.firstVisibleItemIndex > 0 || listState.firstVisibleItemScrollOffset > 0
        }
    }

    LaunchedEffect(Unit) { communityViewModel.onShown() }

    val snapshotClock = rememberSnapshotClock(community)

    Column(Modifier.fillMaxSize()) {
        AttendoTopBar(
            title = "My community",
            subtitle = "Your reports and polls",
            onBack = onBack,
            showDivider = scrolled,
        )

        if (!community.loaded) {
            LoadingPane()
        } else {
            LazyColumn(
                state = listState,
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 32.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                if (community.status != CommunityUiState.Status.FRESH) {
                    item(key = "status") {
                        CommunityStatusRow(
                            status = community.status,
                            onRetry = communityViewModel::refresh,
                        )
                    }
                }

                item(key = "reports-label") { SectionLabel("My reports") }
                item(key = "reports-card") {
                    GroupedTonalCard {
                        when {
                            !community.available -> Text(
                                text = "Community reporting is unavailable in this version of Attendo.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(16.dp),
                            )

                            community.myReports.isEmpty() -> Text(
                                text = "No reports yet. Open a room to file one.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(16.dp),
                            )

                            else -> {
                                community.myReports.forEachIndexed { index, report ->
                                    if (index > 0) InternalRowDivider()
                                    MyReportRow(
                                        report = report,
                                        serverNow = snapshotClock,
                                        onForget = { communityViewModel.forget(report.idempotencyKey) },
                                        onRetry = { communityViewModel.retryNow(report.idempotencyKey) },
                                        onUndo = { communityViewModel.undoReport(report.idempotencyKey) },
                                        onWithdraw = {
                                            communityViewModel.withdrawReport(report.idempotencyKey)
                                        },
                                    )
                                }
                            }
                        }
                    }
                }

                item(key = "polls-label") { SectionLabel("My polls", Modifier.padding(top = 4.dp)) }
                item(key = "polls-card") {
                    GroupedTonalCard {
                        val myPolls = community.myPolls
                        when {
                            !community.available -> Text(
                                text = "Polls are unavailable in this version.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(16.dp),
                            )

                            myPolls == null -> if (community.myPollsSettled) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = 16.dp, vertical = 12.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = "Couldn't load your polls. Check your connection.",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier.weight(1f),
                                    )
                                    TextButton(onClick = communityViewModel::refresh) {
                                        Text("Retry")
                                    }
                                }
                            }

                            myPolls.isEmpty() -> Text(
                                text = "No polls yet. Open a room to create one.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(16.dp),
                            )

                            else -> myPolls.forEachIndexed { index, poll ->
                                if (index > 0) InternalRowDivider()
                                MyPollRow(
                                    poll = poll,
                                    serverNow = snapshotClock,
                                    onUndo = { communityViewModel.undoPoll(poll.id) },
                                    onWithdraw = { communityViewModel.withdrawPoll(poll.id) },
                                )
                            }
                        }
                    }
                }

                item(key = "privacy-info") {
                    SectionHeaderWithInfo(
                        title = "Privacy & reporting ID",
                        explanation = "Reports and polls use a random ID. Your name and email " +
                            "aren't included. Backups never include this ID. Move it through " +
                            "Settings → Reporting identity, or sign in with GitHub to restore " +
                            "your account's ID. Clearing all data removes it from this phone. " +
                            "A linked account keeps its identity.",
                        modifier = Modifier.padding(top = 4.dp),
                    )
                }
            }
        }
    }
}
