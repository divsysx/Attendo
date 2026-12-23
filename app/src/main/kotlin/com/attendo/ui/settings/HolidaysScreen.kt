package com.attendo.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.attendo.ui.components.AttendoDatePickerDialog
import com.attendo.ui.components.AttendoTopBar
import com.attendo.ui.components.GroupedTonalCard
import com.attendo.ui.components.InternalRowDivider
import com.attendo.ui.components.LoadingPane
import com.attendo.ui.components.SectionHeaderWithInfo
import com.attendo.ui.fullLabel
import com.attendo.ui.longLabel

/**
 * The term's holidays, on their own screen.
 */
@Composable
fun HolidaysScreen(
    onBack: () -> Unit,
    viewModel: SettingsViewModel = viewModel(factory = SettingsViewModel.Factory),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    var picking by remember { mutableStateOf(false) }
    val listState = rememberLazyListState()
    val scrolled by remember {
        derivedStateOf {
            listState.firstVisibleItemIndex > 0 || listState.firstVisibleItemScrollOffset > 0
        }
    }

    Column(Modifier.fillMaxSize()) {
        AttendoTopBar(
            title = "Holidays",
            onBack = onBack,
            showDivider = scrolled,
            actions = {
                TextButton(onClick = { picking = true }) {
                    Icon(Icons.Filled.Add, contentDescription = null, Modifier.size(18.dp))
                    Spacer(Modifier.size(4.dp))
                    Text("Add")
                }
            },
        )

        if (!state.loaded) {
            LoadingPane()
            return@Column
        }

        LazyColumn(
            state = listState,
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 32.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item {
                SectionHeaderWithInfo(
                    title = state.holidaysSummary,
                    explanation = "Unmarked classes on holidays are cancelled. They don't " +
                        "affect your percentage. Marked classes stay unchanged.",
                )
            }

            if (state.holidays.isEmpty()) {
                item {
                    GroupedTonalCard {
                        Text(
                            text = "No holidays added.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(16.dp),
                        )
                    }
                }
            } else {
                item(key = "holidays-card") {
                    GroupedTonalCard {
                        state.holidays.forEachIndexed { index, date ->
                            if (index > 0) InternalRowDivider()
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(start = 16.dp, end = 6.dp, top = 10.dp, bottom = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text(
                                        text = date.longLabel(),
                                        style = MaterialTheme.typography.bodyLarge.copy(fontFeatureSettings = "tnum"),
                                    )
                                    Text(
                                        text = date.fullLabel(),
                                        style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                                IconButton(onClick = { viewModel.removeHoliday(date) }) {
                                    Icon(
                                        Icons.Filled.Close,
                                        contentDescription = "Remove ${date.fullLabel()}",
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (picking) {
        AttendoDatePickerDialog(
            initial = state.today.coerceIn(state.calendar.termStart, state.calendar.termEnd),
            earliest = state.calendar.termStart,
            latest = state.calendar.termEnd,
            onPick = viewModel::addHoliday,
            onDismiss = { picking = false },
        )
    }
}
