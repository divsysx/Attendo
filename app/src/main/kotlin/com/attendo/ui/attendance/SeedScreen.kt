package com.attendo.ui.attendance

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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Checkbox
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.attendo.core.data.SeedClash
import com.attendo.core.data.SeedProposal
import com.attendo.ui.AttendoIcons
import com.attendo.ui.components.AttendoPrimaryButton
import com.attendo.ui.components.AttendoTopBar
import com.attendo.ui.components.ChipChoice
import com.attendo.ui.components.EmptyState
import com.attendo.ui.components.GroupedTonalCard
import com.attendo.ui.components.InternalRowDivider
import com.attendo.ui.components.LoadingPane
import com.attendo.ui.components.SectionLabel
import com.attendo.ui.components.TonalAlertBanner
import com.attendo.ui.courses
import com.attendo.ui.hours
import com.attendo.ui.theme.CodeRailStyle
import com.attendo.ui.theme.bands

/** The chip that stands for "I want both batches' classes", where batch is null. */
private const val ALL_BATCHES = "All"

/**
 * Creates a term's courses from one section's page of the printed timetable.
 *
 * Nothing is written until the button at the bottom: the grid knows the section's classes
 * but not which lab batch the student is in, nor which of the courses on the page they
 * actually take, so the screen proposes and the student confirms.
 */
@Composable
fun SeedScreen(
    onBack: () -> Unit,
    onDone: () -> Unit,
    viewModel: SeedViewModel = viewModel(factory = SeedViewModel.Factory),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val listState = rememberLazyListState()
    val scrolled by remember {
        derivedStateOf {
            listState.firstVisibleItemIndex > 0 || listState.firstVisibleItemScrollOffset > 0
        }
    }

    LaunchedEffect(state.created) {
        if (state.created != null) onDone()
    }

    Column(Modifier.fillMaxSize()) {
        AttendoTopBar(
            title = "Seed from timetable",
            onBack = onBack,
            showDivider = scrolled,
        )

        when {
            !state.loaded -> LoadingPane()

            state.sections.isEmpty() -> EmptyState(
                icon = AttendoIcons.AutoAwesome,
                title = "No timetable to read",
                body = "The bundled timetable has no sections in it. Courses can still be " +
                    "added by hand.",
            )

            else -> SeedContent(
                state = state,
                listState = listState,
                onSection = viewModel::setSection,
                onBatch = viewModel::setBatch,
                onToggle = viewModel::toggle,
                onAll = viewModel::selectAll,
                onNone = viewModel::selectNone,
                onApply = viewModel::apply,
            )
        }
    }
}

@Composable
private fun SeedContent(
    state: SeedUiState,
    listState: LazyListState,
    onSection: (String) -> Unit,
    onBatch: (String?) -> Unit,
    onToggle: (String) -> Unit,
    onAll: () -> Unit,
    onNone: () -> Unit,
    onApply: () -> Unit,
) {
    LazyColumn(
        state = listState,
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 32.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            SectionLabel("Your section")
        }
        item {
            GroupedTonalCard {
                ChipChoice(
                    options = state.sections,
                    selected = state.section,
                    label = { it },
                    onSelect = onSection,
                    modifier = Modifier.padding(14.dp),
                )
            }
        }

        if (state.batchOptions.isNotEmpty()) {
            item { SectionLabel("Your lab batch") }
            item {
                GroupedTonalCard {
                    Column(Modifier.padding(14.dp)) {
                        ChipChoice(
                            options = listOf(ALL_BATCHES) + state.batchOptions,
                            selected = state.batch ?: ALL_BATCHES,
                            label = { it },
                            onSelect = { picked -> onBatch(picked.takeUnless { it == ALL_BATCHES }) },
                        )
                        if (state.batch == null) {
                            Spacer(Modifier.height(8.dp))
                            Text(
                                text = "Labs are split by batch. Until you pick one, every batch's " +
                                    "classes are proposed and they will look like clashes.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            }
        }

        if (state.section == null) {
            item {
                Text(
                    text = "Pick your section to see what it is timetabled for.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        } else if (state.proposals.isEmpty()) {
            item {
                Text(
                    text = "Nothing timetabled for ${state.section}.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        } else {
            item {
                SectionLabel("Courses found") {
                    Row {
                        TextButton(onClick = onAll) { Text("All") }
                        TextButton(onClick = onNone) { Text("None") }
                    }
                }
            }

            item(key = "proposals-card") {
                GroupedTonalCard {
                    state.proposals.forEachIndexed { index, proposal ->
                        if (index > 0) InternalRowDivider()
                        ProposalRow(
                            proposal = proposal,
                            checked = proposal.course.code in state.selected,
                            tracked = state.isTracked(proposal),
                            // A batch was chosen and this subject is still split: it is numbered on
                            // a scheme the choice said nothing about, so the student has to look.
                            note = proposal.batches
                                .takeIf { state.batch != null && proposal.needsBatchCheck }
                                ?.let { "Split ${it.joinToString(" / ")}. Check which one is yours" },
                            onToggle = { onToggle(proposal.course.code) },
                        )
                    }
                }
            }

            state.plan?.clashes?.takeIf { it.isNotEmpty() }?.let { clashes ->
                item(key = "clashes-banner") {
                    TonalAlertBanner(
                        accentColor = bands.partialFg,
                        containerColor = bands.partial.copy(alpha = 0.55f),
                        contentColor = MaterialTheme.colorScheme.onSurface,
                    ) {
                        Text(
                            text = "Two classes at once",
                            style = MaterialTheme.typography.titleSmall,
                        )
                        Text(
                            text = "The grid puts ${state.section} in two places at these hours. " +
                                "Usually that means you still have a batch to pick. The classes " +
                                "are created either way, and the ones you do not attend can be " +
                                "cancelled or the course archived.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                item(key = "clashes-card") {
                    GroupedTonalCard {
                        clashes.forEachIndexed { index, clash ->
                            if (index > 0) InternalRowDivider()
                            ClashRow(clash)
                        }
                    }
                }
            }

            item {
                Column(modifier = Modifier.padding(top = 4.dp)) {
                    AttendoPrimaryButton(
                        onClick = onApply,
                        enabled = state.canApply,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            if (state.canApply) {
                                "Create ${courses(state.chosen.size)}"
                            } else {
                                "Nothing ticked"
                            },
                        )
                    }
                    if (state.canApply) {
                        Spacer(Modifier.height(6.dp))
                        Text(
                            text = "${hours(state.unitsChosen)} a week, and the classes since " +
                                "the semester started will be waiting to mark.",
                            style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }

        if (state.problems > 0) {
            item {
                TonalAlertBanner(
                    accentColor = MaterialTheme.colorScheme.error,
                    containerColor = MaterialTheme.colorScheme.errorContainer,
                    contentColor = MaterialTheme.colorScheme.onErrorContainer,
                ) {
                    Text(
                        text = "${state.problems} line${if (state.problems == 1) "" else "s"} of the " +
                            "timetable could not be read, so whatever ${if (state.problems == 1) "it" else "they"} " +
                            "listed is missing here.",
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
        }
    }
}

@Composable
private fun ProposalRow(
    proposal: SeedProposal,
    checked: Boolean,
    tracked: Boolean,
    note: String?,
    onToggle: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .then(
                if (tracked) {
                    Modifier
                } else {
                    Modifier.toggleable(
                        value = checked,
                        role = Role.Checkbox,
                        onValueChange = { onToggle() },
                    )
                },
            )
            .padding(start = 16.dp, end = 16.dp, top = 10.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Checkbox(
            checked = checked && !tracked,
            onCheckedChange = null,
            enabled = !tracked,
        )
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = proposal.course.code,
                style = CodeRailStyle,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (proposal.course.name != proposal.course.code) {
                Text(
                    text = proposal.course.name,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurface,
                )
            }
            Text(
                text = proposal.scheduleLabel,
                style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (note != null) {
                Text(
                    text = note,
                    style = MaterialTheme.typography.bodySmall,
                    color = bands.absentFg,
                )
            }
        }
        Text(
            text = if (tracked) "Tracked" else "${proposal.unitsPerWeek}h",
            style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun ClashRow(clash: SeedClash) {
    Text(
        text = clash.label,
        style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 12.dp),
    )
}
