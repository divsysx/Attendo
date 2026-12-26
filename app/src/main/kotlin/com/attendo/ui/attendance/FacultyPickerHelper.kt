package com.attendo.ui.attendance

import com.attendo.core.data.Glossary

/**
 * Pure filtering, sorting, and normalization helpers for the 2-step Instructor Picker.
 *
 * Keeps the directory lookup and manual-entry sanitization identical between Android and Web,
 * and decoupled from Compose UI state so every edge case is unit-testable.
 */
object FacultyPickerHelper {
    const val MAX_LENGTH: Int = 120

    /**
     * Converts a timetable faculty [Glossary] into a sorted list of `(code, fullName)` pairs,
     * ordered case-insensitively by full name and tie-broken by code. Blank names are dropped.
     */
    fun optionsFrom(glossary: Glossary?): List<Pair<String, String>> {
        if (glossary == null) return emptyList()
        return glossary.entries
            .mapNotNull { (code, name) ->
                val trimmedName = name.trim()
                val trimmedCode = code.trim()
                if (trimmedName.isEmpty()) null else trimmedCode to trimmedName
            }
            .sortedWith(
                compareBy<Pair<String, String>>(
                    { it.second.lowercase() },
                    { it.first.lowercase() },
                ),
            )
    }

    /**
     * Case-insensitive substring match against either full name or faculty code.
     * Blank queries return the full list untouched.
     */
    fun filter(
        options: List<Pair<String, String>>,
        query: String,
    ): List<Pair<String, String>> {
        val needle = query.trim().lowercase()
        if (needle.isEmpty()) return options
        return options.filter { (code, name) ->
            name.lowercase().contains(needle) || code.lowercase().contains(needle)
        }
    }

    /**
     * True when [current] is non-blank and does not match any directory professor's full name
     * (case-insensitively), used to pre-fill the manual entry step.
     */
    fun isCustomInstructor(
        current: String,
        options: List<Pair<String, String>>,
    ): Boolean {
        val trimmed = current.trim()
        if (trimmed.isEmpty()) return false
        return options.none { (_, name) -> name.equals(trimmed, ignoreCase = true) }
    }

    /**
     * Trims and clamps a manually entered instructor name to [MAX_LENGTH] characters,
     * returning `null` when blank.
     */
    fun normalizeManualInstructor(raw: String): String? {
        val trimmed = raw.trim()
        return if (trimmed.isEmpty()) null else trimmed.take(MAX_LENGTH)
    }
}
