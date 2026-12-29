package com.attendo.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.attendo.ui.components.AttendoTopBar
import com.attendo.ui.components.GroupedTonalCard
import com.attendo.ui.components.LoadingPane
import com.attendo.ui.components.SectionHeaderWithInfo
import com.attendo.ui.dayMonth

/**
 * Which Saturdays in the term are teaching days, on their own screen.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun WorkingSaturdaysScreen(
    onBack: () -> Unit,
    viewModel: SettingsViewModel = viewModel(factory = SettingsViewModel.Factory),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    if (state.loaded && state.saturdayIsRecurring) {
        LaunchedEffect(Unit) { onBack() }
        return
    }
    val listState = rememberLazyListState()
    val scrolled by remember {
        derivedStateOf {
            listState.firstVisibleItemIndex > 0 || listState.firstVisibleItemScrollOffset > 0
        }
    }

    Column(Modifier.fillMaxSize()) {
        AttendoTopBar(
            title = "Working Saturdays",
            onBack = onBack,
            showDivider = scrolled,
        )

        if (!state.loaded) {
            LoadingPane()
            return@Column
        }

        val calendar = state.calendar
        val saturdays = remember(calendar.termStart, calendar.termEnd) {
            calendar.saturdaysInTerm()
        }

        LazyColumn(
            state = listState,
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 32.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item {
                SectionHeaderWithInfo(
                    title = state.workingSaturdaysSummary,
                    explanation = "Saturdays are off by default. Select a date to add its " +
                        "scheduled classes immediately. Deselect it to remove unmarked " +
                        "classes. Recorded attendance stays unchanged.",
                )
            }

            item {
                GroupedTonalCard {
                    FlowRow(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(14.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        saturdays.forEach { date ->
                            val isWorking = date in calendar.workingSaturdays
                            FilterChip(
                                selected = isWorking,
                                onClick = {
                                    if (isWorking) {
                                        viewModel.removeWorkingSaturday(date)
                                    } else {
                                        viewModel.addWorkingSaturday(date)
                                    }
                                },
                                shape = RoundedCornerShape(8.dp),
                                colors = FilterChipDefaults.filterChipColors(
                                    containerColor = MaterialTheme.colorScheme.surfaceVariant,
                                    labelColor = MaterialTheme.colorScheme.onSurface,
                                    selectedContainerColor = MaterialTheme.colorScheme.primary,
                                    selectedLabelColor = MaterialTheme.colorScheme.onPrimary,
                                    selectedLeadingIconColor = MaterialTheme.colorScheme.onPrimary,
                                ),
                                border = FilterChipDefaults.filterChipBorder(
                                    enabled = true,
                                    selected = isWorking,
                                    borderColor = MaterialTheme.colorScheme.outline,
                                    borderWidth = 0.5.dp,
                                ),
                                label = {
                                    Text(
                                        text = date.dayMonth(),
                                        style = MaterialTheme.typography.labelLarge.copy(fontFeatureSettings = "tnum"),
                                    )
                                },
                            )
                        }
                    }
                }
            }
        }
    }
}
