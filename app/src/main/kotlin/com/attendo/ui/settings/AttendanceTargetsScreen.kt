package com.attendo.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.attendo.core.model.Percent
import com.attendo.ui.components.AttendoPrimaryButton
import com.attendo.ui.components.AttendoTopBar
import com.attendo.ui.components.ConfirmDialog
import com.attendo.ui.components.GroupedTonalCard
import com.attendo.ui.components.LoadingPane
import com.attendo.ui.components.PercentPicker
import com.attendo.ui.components.SectionHeaderWithInfo
import com.attendo.ui.courses

/**
 * The three target decisions, on one screen, and nothing else.
 */
@Composable
fun AttendanceTargetsScreen(
    onBack: () -> Unit,
    viewModel: SettingsViewModel = viewModel(factory = SettingsViewModel.Factory),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    var confirming by remember { mutableStateOf(false) }
    val listState = rememberLazyListState()
    val scrolled by remember {
        derivedStateOf {
            listState.firstVisibleItemIndex > 0 || listState.firstVisibleItemScrollOffset > 0
        }
    }

    var bulkBasisPoints by rememberSaveable {
        mutableIntStateOf(state.settings.courseTarget.basisPoints)
    }
    val bulk = Percent.ofBasisPoints(bulkBasisPoints)

    Column(Modifier.fillMaxSize()) {
        AttendoTopBar(
            title = "Attendance Targets",
            onBack = onBack,
            showDivider = scrolled,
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
                    title = "Overall target",
                    explanation = "The threshold the figure on your Attendance tab is judged " +
                        "against. It does not change any course's own target.",
                )
            }
            item {
                GroupedTonalCard {
                    PercentPicker(
                        value = state.settings.overallTarget,
                        onSelect = viewModel::setOverallTarget,
                        modifier = Modifier.padding(16.dp),
                    )
                }
            }

            item {
                SectionHeaderWithInfo(
                    title = "Default for new courses",
                    explanation = "What a course starts at when you add it. Changing this does " +
                        "not touch the courses you already have — they keep the target " +
                        "they were given, which is the point of setting one per course.",
                    modifier = Modifier.padding(top = 4.dp),
                )
            }
            item {
                GroupedTonalCard {
                    PercentPicker(
                        value = state.settings.courseTarget,
                        onSelect = viewModel::setCourseTarget,
                        modifier = Modifier.padding(16.dp),
                    )
                }
            }

            item {
                SectionHeaderWithInfo(
                    title = "Apply to every course",
                    explanation = if (state.courseCount == 0) {
                        "You are not tracking any courses yet, so there is nothing to " +
                            "apply a target to."
                    } else {
                        "Sets one target on all ${courses(state.courseCount)} you are " +
                            "tracking at once. Archived courses are left exactly as they " +
                            "are — a finished course's target is part of a closed record."
                    },
                    modifier = Modifier.padding(top = 4.dp),
                )
            }
            item {
                GroupedTonalCard {
                    Column(Modifier.padding(16.dp)) {
                        PercentPicker(
                            value = bulk,
                            onSelect = { chosen -> bulkBasisPoints = chosen.basisPoints },
                            enabled = state.courseCount > 0,
                        )
                        Spacer(Modifier.height(12.dp))
                        AttendoPrimaryButton(
                            onClick = { confirming = true },
                            enabled = state.courseCount > 0,
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                text = if (state.courseCount == 1) {
                                    "Apply to 1 active course"
                                } else {
                                    "Apply to ${state.courseCount} active courses"
                                },
                                style = MaterialTheme.typography.labelLarge.copy(fontFeatureSettings = "tnum"),
                            )
                        }
                    }
                }
            }
        }
    }

    if (confirming) {
        ConfirmDialog(
            title = "Apply ${bulk.format(2)}% to every active course?",
            body = "This sets ${bulk.format(2)}% on all ${courses(state.courseCount)} you are " +
                "tracking. Archived courses are not changed. You can set any course back to " +
                "its own target afterwards from that course's screen.",
            confirmLabel = "Apply",
            destructive = false,
            onConfirm = { viewModel.applyTargetToAllActiveCourses(bulk) },
            onDismiss = { confirming = false },
        )
    }
}
