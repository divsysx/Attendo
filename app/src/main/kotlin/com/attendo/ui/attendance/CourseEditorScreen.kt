package com.attendo.ui.attendance

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.attendo.core.model.SessionKind
import com.attendo.core.model.TimeGrid
import com.attendo.ui.components.AttendoPrimaryButton
import com.attendo.ui.components.AttendoTopBar
import com.attendo.ui.components.ChipChoice
import com.attendo.ui.components.GroupedTonalCard
import com.attendo.ui.components.InternalRowDivider
import com.attendo.ui.components.KindTag
import com.attendo.ui.components.PercentPicker
import com.attendo.ui.components.SectionHeaderWithInfo
import com.attendo.ui.components.SectionLabel
import com.attendo.ui.components.rememberEditableText
import com.attendo.ui.hours
import com.attendo.ui.label
import com.attendo.ui.shortLabel
import com.attendo.ui.theme.CodeRailStyle
import com.attendo.ui.theme.LocalReducedMotion
import java.time.DayOfWeek

/** Sunday never teaches, so it is never offered. */
private val SLOT_DAYS: List<DayOfWeek> = DayOfWeek.entries.filter { it != DayOfWeek.SUNDAY }

/**
 * Add or correct one course, along with the weekly slots that generate its classes.
 *
 * The slots are on this screen rather than behind another tap because a course with no slot
 * produces no class and therefore no attendance — the two belong in the same act of setup.
 */
@Composable
fun CourseEditorScreen(
    courseId: Long,
    onDone: () -> Unit,
    viewModel: CourseEditorViewModel = viewModel(
        factory = CourseEditorViewModel.factory(courseId),
    ),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    var editing by remember { mutableStateOf<SlotDraft?>(null) }
    var addingSlot by remember { mutableStateOf(false) }
    var pickingInstructor by remember { mutableStateOf(false) }
    val scrollState = rememberScrollState()
    val scrolled by remember { derivedStateOf { scrollState.value > 0 } }

    // Seeded once the course has been read — an existing one arrives a moment after the first
    // frame — and owned here afterwards. Typing a code used to go out through the editor's
    // state, get combined with a Room flow of the course's patterns, and come back a frame
    // later as this field's value, which is how a caret ends up behind the word. The
    // capitalising keyboard on the code field made it worse, since the IME had its own idea of
    // the composing region.
    var code by rememberEditableText(state.code, state.loaded)
    var name by rememberEditableText(state.name, state.loaded)

    // The write is the screen's whole purpose, so it leaves the moment the write lands.
    LaunchedEffect(state.saved) {
        if (state.saved) onDone()
    }

    Column(Modifier.fillMaxSize()) {
        AttendoTopBar(
            title = if (state.isNew) "New course" else state.code.ifBlank { "Course" },
            subtitle = if (state.isNew) null else state.name.ifBlank { null },
            onBack = onDone,
            showDivider = scrolled,
            actions = {
                TextButton(onClick = viewModel::save, enabled = state.canSave) {
                    Text("Save")
                }
            },
        )

        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(scrollState)
                .imePadding()
                .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            GroupedTonalCard {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    OutlinedTextField(
                        value = code,
                        onValueChange = { edit ->
                            code = edit
                            viewModel.setCode(edit.text)
                        },
                        label = { Text("Code") },
                        placeholder = { Text("CS201") },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(
                            capitalization = KeyboardCapitalization.Characters,
                        ),
                        supportingText = { Text("Use the timetable code.") },
                        modifier = Modifier.fillMaxWidth(),
                    )

                    OutlinedTextField(
                        value = name,
                        onValueChange = { edit ->
                            name = edit
                            viewModel.setName(edit.text)
                        },
                        label = { Text("Name") },
                        placeholder = { Text("Data Structures") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )

                    InstructorSelectorRow(
                        instructor = state.instructor,
                        onClick = { pickingInstructor = true },
                    )
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionLabel("Target")
                GroupedTonalCard {
                    // The same control the Attendance Targets screen gives the default, so the two
                    // places a target is set cannot drift into two different ideas of what a target
                    // is. This is what the course starts at; Course Detail's Target row changes it
                    // afterwards, through the same picker and the same stored field.
                    PercentPicker(
                        value = state.target,
                        onSelect = viewModel::setTarget,
                        modifier = Modifier.padding(16.dp),
                    )
                }
            }

            if (!state.isNew) {
                GroupedTonalCard {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .toggleable(
                                value = state.archived,
                                role = Role.Switch,
                                onValueChange = viewModel::setArchived,
                            )
                            .padding(horizontal = 16.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text("Archived", style = MaterialTheme.typography.bodyLarge)
                            Text(
                                text = "Keeps your history, excludes this course from attendance " +
                                    "and stops adding classes.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        Switch(checked = state.archived, onCheckedChange = null)
                    }
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (state.isNew) {
                    SectionLabel("Weekly slots") {
                        IconButton(onClick = { addingSlot = true }) {
                            Icon(Icons.Filled.Add, contentDescription = "Add a slot")
                        }
                    }
                } else {
                    SectionHeaderWithInfo(
                        title = "Weekly slots",
                        explanation = "Changes apply from today. Past marked classes stay unchanged.",
                    ) {
                        IconButton(onClick = { addingSlot = true }) {
                            Icon(Icons.Filled.Add, contentDescription = "Add a slot")
                        }
                    }
                }

                if (state.slots.isEmpty()) {
                    GroupedTonalCard {
                        Text(
                            text = "Add a weekly slot to schedule classes automatically.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(16.dp),
                        )
                    }
                } else {
                    GroupedTonalCard {
                        state.slots.forEachIndexed { index, slot ->
                            if (index > 0) InternalRowDivider()
                            SlotRow(
                                slot = slot,
                                onClick = { editing = slot },
                                onRemove = { viewModel.removeSlot(slot) },
                            )
                        }
                    }
                    Text(
                        text = "${hours(state.unitsPerWeek)}/week" +
                            if (state.isNew) " · Saved with the course" else "",
                        style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }

            AttendoPrimaryButton(
                onClick = viewModel::save,
                enabled = state.canSave,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(if (state.isNew) "Create course" else "Save changes")
            }

            Spacer(Modifier.height(16.dp))
        }
    }

    if (addingSlot) {
        SlotDialog(
            initial = SlotDraft(),
            occupied = { day, id -> state.slots.occupiedHours(day, id) },
            onConfirm = {
                viewModel.addSlot(it)
                addingSlot = false
            },
            onDismiss = { addingSlot = false },
        )
    }

    editing?.let { slot ->
        SlotDialog(
            initial = slot,
            occupied = { day, id -> state.slots.occupiedHours(day, id) },
            onConfirm = {
                viewModel.updateSlot(it)
                editing = null
            },
            onDismiss = { editing = null },
        )
    }

    if (pickingInstructor) {
        FacultyPickerSheet(
            currentInstructor = state.instructor,
            facultyOptions = state.facultyOptions,
            onSelect = { selected ->
                viewModel.setInstructor(selected)
                pickingInstructor = false
            },
            onDismiss = { pickingInstructor = false },
        )
    }
}

@Composable
private fun InstructorSelectorRow(
    instructor: String,
    onClick: () -> Unit,
) {
    val hasInstructor = instructor.isNotBlank()
    Surface(
        shape = RoundedCornerShape(4.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .semantics {
                contentDescription = if (hasInstructor) {
                    "Instructor (optional): $instructor. Double tap to change."
                } else {
                    "Instructor (optional): Use timetable. Double tap to choose."
                }
            }
            .clickable(role = Role.Button, onClick = onClick),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "Instructor (optional)",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(2.dp))
                Text(
                    text = if (hasInstructor) instructor else "Use timetable (optional)",
                    style = MaterialTheme.typography.bodyLarge,
                    color = if (hasInstructor) {
                        MaterialTheme.colorScheme.onSurface
                    } else {
                        MaterialTheme.colorScheme.onSurfaceVariant
                    },
                )
            }
            Icon(
                imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun FacultyPickerSheet(
    currentInstructor: String,
    facultyOptions: List<Pair<String, String>>,
    onSelect: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val reducedMotion = LocalReducedMotion.current
    var manualMode by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    var manualText by remember(currentInstructor, facultyOptions) {
        mutableStateOf(
            if (FacultyPickerHelper.isCustomInstructor(currentInstructor, facultyOptions)) {
                currentInstructor.take(FacultyPickerHelper.MAX_LENGTH)
            } else {
                ""
            },
        )
    }

    val filtered = remember(facultyOptions, query) {
        FacultyPickerHelper.filter(facultyOptions, query)
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = MaterialTheme.colorScheme.surface,
    ) {
        AnimatedContent(
            targetState = manualMode,
            transitionSpec = {
                if (reducedMotion) {
                    EnterTransition.None togetherWith ExitTransition.None
                } else {
                    fadeIn(tween(150)) togetherWith fadeOut(tween(120))
                }
            },
            label = "FacultyPickerStep",
        ) { isManual ->
            if (!isManual) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .navigationBarsPadding()
                        .imePadding()
                        .padding(start = 16.dp, end = 16.dp, bottom = 20.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = "Choose instructor",
                            style = MaterialTheme.typography.titleLarge,
                        )
                        if (currentInstructor.isNotBlank()) {
                            TextButton(onClick = { onSelect("") }) {
                                Text("Clear instructor")
                            }
                        }
                    }

                    OutlinedTextField(
                        value = query,
                        onValueChange = { query = it },
                        label = { Text("Search faculty") },
                        placeholder = { Text("Name or code (e.g. DRB)") },
                        leadingIcon = {
                            Icon(Icons.Filled.Search, contentDescription = null)
                        },
                        trailingIcon = if (query.isNotEmpty()) {
                            {
                                IconButton(onClick = { query = "" }) {
                                    Icon(Icons.Filled.Close, contentDescription = "Clear search")
                                }
                            }
                        } else {
                            null
                        },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )

                    if (filtered.isEmpty()) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 12.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Text(
                                text = if (facultyOptions.isEmpty()) {
                                    "No faculty directory loaded for this semester."
                                } else {
                                    "No matching instructor in the directory."
                                },
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            AttendoPrimaryButton(
                                onClick = {
                                    if (manualText.isBlank() && query.isNotBlank()) {
                                        manualText = query.trim().take(FacultyPickerHelper.MAX_LENGTH)
                                    }
                                    manualMode = true
                                },
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Text("Not in the list? Add manually")
                            }
                        }
                    } else {
                        GroupedTonalCard(modifier = Modifier.fillMaxWidth()) {
                            LazyColumn(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(max = 320.dp),
                            ) {
                                itemsIndexed(
                                    items = filtered,
                                    key = { _, (code, name) -> "$code:$name" },
                                ) { index, (code, fullName) ->
                                    if (index > 0) InternalRowDivider()
                                    val selected = currentInstructor.equals(fullName, ignoreCase = true)
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .heightIn(min = 48.dp)
                                            .clickable(role = Role.Button) { onSelect(fullName) }
                                            .padding(horizontal = 16.dp, vertical = 10.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                                    ) {
                                        Text(
                                            text = fullName,
                                            style = MaterialTheme.typography.bodyLarge,
                                            color = MaterialTheme.colorScheme.onSurface,
                                            modifier = Modifier.weight(1f),
                                        )
                                        if (code.isNotBlank()) {
                                            Surface(
                                                shape = RoundedCornerShape(6.dp),
                                                color = MaterialTheme.colorScheme.surfaceVariant,
                                            ) {
                                                Text(
                                                    text = code,
                                                    style = CodeRailStyle,
                                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                                    modifier = Modifier.padding(
                                                        horizontal = 8.dp,
                                                        vertical = 3.dp,
                                                    ),
                                                )
                                            }
                                        }
                                        if (selected) {
                                            Icon(
                                                imageVector = Icons.Filled.Check,
                                                contentDescription = "Selected",
                                                tint = MaterialTheme.colorScheme.primary,
                                                modifier = Modifier.size(18.dp),
                                            )
                                        }
                                    }
                                }
                            }
                        }

                        GroupedTonalCard(modifier = Modifier.fillMaxWidth()) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 48.dp)
                                    .clickable(role = Role.Button) {
                                        if (manualText.isBlank() && query.isNotBlank()) {
                                            manualText = query.trim().take(FacultyPickerHelper.MAX_LENGTH)
                                        }
                                        manualMode = true
                                    }
                                    .padding(horizontal = 16.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Icon(
                                    imageVector = Icons.Filled.Add,
                                    contentDescription = null,
                                    tint = MaterialTheme.colorScheme.primary,
                                )
                                Text(
                                    text = "Not in the list? Add manually",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurface,
                                )
                            }
                        }
                    }
                }
            } else {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .verticalScroll(rememberScrollState())
                        .navigationBarsPadding()
                        .imePadding()
                        .padding(start = 16.dp, end = 16.dp, bottom = 24.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        TextButton(
                            onClick = { manualMode = false },
                            modifier = Modifier.heightIn(min = 48.dp),
                        ) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp),
                            )
                            Spacer(Modifier.widthIn(min = 6.dp))
                            Text("Back to list")
                        }
                    }

                    Text(
                        text = "Add instructor manually",
                        style = MaterialTheme.typography.titleLarge,
                    )

                    OutlinedTextField(
                        value = manualText,
                        onValueChange = {
                            manualText = it.take(FacultyPickerHelper.MAX_LENGTH)
                        },
                        label = { Text("Instructor name") },
                        placeholder = { Text("e.g. Prof. R. Sharma") },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(
                            capitalization = KeyboardCapitalization.Words,
                        ),
                        supportingText = {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text("Leave blank to use timetable.")
                                Text(
                                    text = "${manualText.length} / ${FacultyPickerHelper.MAX_LENGTH}",
                                    style = MaterialTheme.typography.bodySmall.copy(
                                        fontFeatureSettings = "tnum",
                                    ),
                                )
                            }
                        },
                        modifier = Modifier.fillMaxWidth(),
                    )

                    AttendoPrimaryButton(
                        onClick = {
                            val normalized = FacultyPickerHelper
                                .normalizeManualInstructor(manualText)
                                .orEmpty()
                            onSelect(normalized)
                        },
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text("Save")
                    }
                }
            }
        }
    }
}

@Composable
private fun SlotRow(
    slot: SlotDraft,
    onClick: () -> Unit,
    onRemove: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(start = 16.dp, end = 6.dp, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            text = slot.dayOfWeek.shortLabel(),
            style = MaterialTheme.typography.bodyMedium,
            modifier = Modifier.widthIn(min = 44.dp),
        )
        Text(
            text = slot.slotLabel,
            style = CodeRailStyle,
            color = MaterialTheme.colorScheme.onSurface,
            modifier = Modifier.weight(1f),
        )
        KindTag(slot.kind)
        if (slot.room.isNotBlank()) {
            Text(
                text = slot.room,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        IconButton(onClick = onRemove) {
            Icon(
                Icons.Filled.Close,
                contentDescription = "Remove ${slot.dayOfWeek.shortLabel()} ${slot.slotLabel} slot",
            )
        }
    }
}

/**
 * One weekly slot: day, hour, length, kind, room.
 *
 * The length chips and start-hour chips police each other through [TimeGrid.fits], so a
 * three-hour lab cannot be placed at 5pm when the teaching day ends at 6.
 */
@Composable
private fun SlotDialog(
    initial: SlotDraft,
    occupied: (DayOfWeek, Long) -> Set<Int>,
    onConfirm: (SlotDraft) -> Unit,
    onDismiss: () -> Unit,
) {
    var draft by remember { mutableStateOf(initial) }
    val taken = occupied(draft.dayOfWeek, draft.patternId)
    val clashes = (draft.startHour until draft.startHour + draft.units).any { it in taken }

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = MaterialTheme.colorScheme.surface,
        title = { Text(if (initial.isNew) "Add a slot" else "Edit slot") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text("Day", style = MaterialTheme.typography.labelMedium)
                Spacer(Modifier.height(6.dp))
                ChipChoice(
                    options = SLOT_DAYS,
                    selected = draft.dayOfWeek,
                    label = { it.shortLabel() },
                    onSelect = { draft = draft.copy(dayOfWeek = it) },
                )

                Spacer(Modifier.height(12.dp))
                Text("Starts at", style = MaterialTheme.typography.labelMedium)
                Spacer(Modifier.height(6.dp))
                ChipChoice(
                    options = TimeGrid.startHours,
                    selected = draft.startHour,
                    label = { TimeGrid.slotLabel(it) },
                    onSelect = { draft = draft.copy(startHour = it) },
                    enabled = { TimeGrid.fits(it, draft.units) },
                )

                Spacer(Modifier.height(12.dp))
                Text("Length", style = MaterialTheme.typography.labelMedium)
                Spacer(Modifier.height(6.dp))
                ChipChoice(
                    options = (1..TimeGrid.MAX_UNITS_PER_SESSION).toList(),
                    selected = draft.units,
                    label = { hours(it) },
                    onSelect = { draft = draft.copy(units = it) },
                    enabled = { TimeGrid.fits(draft.startHour, it) },
                )

                Spacer(Modifier.height(12.dp))
                Text("Kind", style = MaterialTheme.typography.labelMedium)
                Spacer(Modifier.height(6.dp))
                ChipChoice(
                    options = SessionKind.entries.toList(),
                    selected = draft.kind,
                    label = { it.label() },
                    onSelect = { draft = draft.copy(kind = it) },
                )

                Spacer(Modifier.height(12.dp))
                OutlinedTextField(
                    value = draft.room,
                    onValueChange = { draft = draft.copy(room = it) },
                    label = { Text("Room (optional)") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )

                if (clashes) {
                    Spacer(Modifier.height(8.dp))
                    Text(
                        text = "This overlaps another slot for this course.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error,
                    )
                }
            }
        },
        confirmButton = {
            TextButton(
                onClick = { onConfirm(draft) },
                enabled = draft.fits && !clashes,
            ) {
                Text(if (initial.isNew) "Add" else "Save")
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

/**
 * The hours a course's other slots already cover on one weekday, so two of its own classes
 * are not booked into the same hour.
 *
 * [except] is the slot being edited, which does not clash with itself.
 */
private fun List<SlotDraft>.occupiedHours(day: DayOfWeek, except: Long): Set<Int> =
    filter { it.dayOfWeek == day && it.patternId != except }
        .flatMap { slot -> slot.startHour until slot.startHour + slot.units }
        .toSet()
