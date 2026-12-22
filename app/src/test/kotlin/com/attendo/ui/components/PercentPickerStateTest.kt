package com.attendo.ui.components

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import com.attendo.core.model.Percent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * Pure state-transition tests for [PercentPickerFieldState] in `Pickers.kt`.
 *
 * Verifies that typing decimal attendance targets (e.g. `75.54`, `75.05`) preserves
 * exact [TextFieldValue] text, cursor [TextRange], and IME composition across both
 * synchronous and asynchronous `StateFlow` round-trips, while silently rejecting
 * invalid keystrokes without jumping the cursor.
 */
class PercentPickerStateTest {

    @Test
    fun `full decimal typing sequence advances cursor cleanly across async emissions`() {
        var state = PercentPickerFieldState.initial(Percent.DEFAULT_TARGET)
        assertEquals("75", state.field.text)
        assertEquals(TextRange(2), state.field.selection)

        // Clear field
        var (next, emitted) = state.onValueChange(TextFieldValue("", TextRange(0)))
        state = next
        assertNull(emitted)
        assertEquals("", state.field.text)
        assertEquals(TextRange(0), state.field.selection)

        // Type "7"
        val step1 = state.onValueChange(TextFieldValue("7", TextRange(1)))
        state = step1.first
        assertEquals(Percent.ofBasisPoints(700), step1.second)
        assertEquals("7", state.field.text)
        assertEquals(TextRange(1), state.field.selection)

        // Recomposition before async StateFlow delivers 700 (external is still 7500)
        state = state.syncExternalValue(Percent.DEFAULT_TARGET)
        assertEquals("7", state.field.text)
        assertEquals(TextRange(1), state.field.selection)

        // Async StateFlow delivers 700
        state = state.syncExternalValue(Percent.ofBasisPoints(700))
        assertEquals("7", state.field.text)
        assertEquals(TextRange(1), state.field.selection)

        // Type "75"
        val step2 = state.onValueChange(TextFieldValue("75", TextRange(2)))
        state = step2.first
        assertEquals(Percent.ofBasisPoints(7500), step2.second)
        state = state.syncExternalValue(Percent.ofBasisPoints(7500))
        assertEquals("75", state.field.text)
        assertEquals(TextRange(2), state.field.selection)

        // Type "75."
        val step3 = state.onValueChange(TextFieldValue("75.", TextRange(3)))
        state = step3.first
        assertNull(step3.second)
        state = state.syncExternalValue(Percent.ofBasisPoints(7500))
        assertEquals("75.", state.field.text)
        assertEquals(TextRange(3), state.field.selection)

        // Type "75.5" — recomposition runs before StateFlow delivers 7550
        val step4 = state.onValueChange(TextFieldValue("75.5", TextRange(4)))
        state = step4.first
        assertEquals(Percent.ofBasisPoints(7550), step4.second)
        state = state.syncExternalValue(Percent.ofBasisPoints(7500))
        assertEquals("75.5", state.field.text)
        assertEquals(TextRange(4), state.field.selection)

        // Async StateFlow delivers 7550
        state = state.syncExternalValue(Percent.ofBasisPoints(7550))
        assertEquals("75.5", state.field.text)
        assertEquals(TextRange(4), state.field.selection)

        // Type "75.54"
        val step5 = state.onValueChange(TextFieldValue("75.54", TextRange(5)))
        state = step5.first
        assertEquals(Percent.ofBasisPoints(7554), step5.second)
        state = state.syncExternalValue(Percent.ofBasisPoints(7550))
        assertEquals("75.54", state.field.text)
        assertEquals(TextRange(5), state.field.selection)
        state = state.syncExternalValue(Percent.ofBasisPoints(7554))
        assertEquals("75.54", state.field.text)
        assertEquals(TextRange(5), state.field.selection)
    }

    @Test
    fun `typing zero tenths sequence preserves 75_0 and advances cleanly to 75_05`() {
        var state = PercentPickerFieldState.initial(Percent.DEFAULT_TARGET)

        // "75" -> "75."
        val dot = state.onValueChange(TextFieldValue("75.", TextRange(3)))
        state = dot.first
        assertNull(dot.second)
        assertEquals("75.", state.field.text)
        assertEquals(TextRange(3), state.field.selection)

        // "75." -> "75.0" (parses to 7500 bp, same as external 7500 bp — must NOT reformat to "75")
        val zero = state.onValueChange(TextFieldValue("75.0", TextRange(4)))
        state = zero.first
        assertEquals(Percent.ofBasisPoints(7500), zero.second)
        state = state.syncExternalValue(Percent.ofBasisPoints(7500))
        assertEquals("75.0", state.field.text)
        assertEquals(TextRange(4), state.field.selection)

        // "75.0" -> "75.05"
        val five = state.onValueChange(TextFieldValue("75.05", TextRange(5)))
        state = five.first
        assertEquals(Percent.ofBasisPoints(7505), five.second)
        state = state.syncExternalValue(Percent.ofBasisPoints(7500))
        assertEquals("75.05", state.field.text)
        assertEquals(TextRange(5), state.field.selection)
        state = state.syncExternalValue(Percent.ofBasisPoints(7505))
        assertEquals("75.05", state.field.text)
        assertEquals(TextRange(5), state.field.selection)
    }

    @Test
    fun `stale in-flight echo during rapid typing does not overwrite newer decimal digit`() {
        var state = PercentPickerFieldState.initial(Percent.DEFAULT_TARGET)

        state = state.onValueChange(TextFieldValue("75.", TextRange(3))).first
        state = state.onValueChange(TextFieldValue("75.5", TextRange(4))).first
        // User types '4' before StateFlow delivers 7550
        val secondDigit = state.onValueChange(TextFieldValue("75.54", TextRange(5)))
        state = secondDigit.first
        assertEquals(Percent.ofBasisPoints(7554), secondDigit.second)

        // Delayed echo of 7550 arrives from StateFlow
        state = state.syncExternalValue(Percent.ofBasisPoints(7550))
        assertEquals("75.54", state.field.text)
        assertEquals(TextRange(5), state.field.selection)

        // Echo of 7554 arrives
        state = state.syncExternalValue(Percent.ofBasisPoints(7554))
        assertEquals("75.54", state.field.text)
        assertEquals(TextRange(5), state.field.selection)
    }

    @Test
    fun `stale in-flight echo after backspace to trailing dot does not resurrect deleted digit`() {
        var state = PercentPickerFieldState.initial(Percent.DEFAULT_TARGET)

        state = state.onValueChange(TextFieldValue("75.", TextRange(3))).first
        state = state.onValueChange(TextFieldValue("75.5", TextRange(4))).first
        // User immediately backspaces to "75." before 7550 echoes back
        val backspaced = state.onValueChange(TextFieldValue("75.", TextRange(3)))
        state = backspaced.first
        assertNull(backspaced.second)

        // Delayed echo of 7550 arrives
        state = state.syncExternalValue(Percent.ofBasisPoints(7550))
        assertEquals("75.", state.field.text)
        assertEquals(TextRange(3), state.field.selection)
    }

    @Test
    fun `rejected inputs keep text and cursor intact without snapping backwards`() {
        var state = PercentPickerFieldState.initial(Percent.ofBasisPoints(7554))
        assertEquals("75.54", state.field.text)
        assertEquals(TextRange(5), state.field.selection)

        // 3rd decimal digit rejected
        val thirdDecimal = state.onValueChange(TextFieldValue("75.543", TextRange(6)))
        assertNull(thirdDecimal.second)
        assertEquals("75.54", thirdDecimal.first.field.text)
        assertEquals(TextRange(5), thirdDecimal.first.field.selection)

        // Second decimal point rejected
        val secondDot = state.onValueChange(TextFieldValue("75.54.", TextRange(6)))
        assertNull(secondDot.second)
        assertEquals("75.54", secondDot.first.field.text)
        assertEquals(TextRange(5), secondDot.first.field.selection)

        // Non-numeric character rejected
        val alpha = state.onValueChange(TextFieldValue("75.54a", TextRange(6)))
        assertNull(alpha.second)
        assertEquals("75.54", alpha.first.field.text)
        assertEquals(TextRange(5), alpha.first.field.selection)

        // > 100 rejected ("100." + "5" -> stays "100." with cursor at 4)
        var hundred = PercentPickerFieldState.initial(Percent.FULL)
        hundred = hundred.onValueChange(TextFieldValue("100.", TextRange(4))).first
        val overHundred = hundred.onValueChange(TextFieldValue("100.5", TextRange(5)))
        assertNull(overHundred.second)
        assertEquals("100.", overHundred.first.field.text)
        assertEquals(TextRange(4), overHundred.first.field.selection)

        // Whole > 100 rejected ("10" + "1" -> stays "10" with cursor at 2)
        var ten = PercentPickerFieldState.initial(Percent.ofBasisPoints(1000))
        val hundredOne = ten.onValueChange(TextFieldValue("101", TextRange(3)))
        assertNull(hundredOne.second)
        assertEquals("10", hundredOne.first.field.text)
        assertEquals(TextRange(2), hundredOne.first.field.selection)
    }

    @Test
    fun `pure cursor movement preserves selection without emitting`() {
        val state = PercentPickerFieldState.initial(Percent.ofBasisPoints(7554))
        val moved = state.onValueChange(TextFieldValue("75.54", TextRange(3)))
        assertNull(moved.second)
        assertEquals("75.54", moved.first.field.text)
        assertEquals(TextRange(3), moved.first.field.selection)
    }

    @Test
    fun `slider drag updates text cleanly and places cursor at end`() {
        var state = PercentPickerFieldState.initial(Percent.ofBasisPoints(7554))
        val dragged = state.onSliderChange(80.4f)
        state = dragged.first
        assertEquals(Percent.ofBasisPoints(8000), dragged.second)
        assertEquals("80", state.field.text)
        assertEquals(TextRange(2), state.field.selection)

        // Echo from StateFlow keeps it intact
        state = state.syncExternalValue(Percent.ofBasisPoints(8000))
        assertEquals("80", state.field.text)
        assertEquals(TextRange(2), state.field.selection)
    }

    @Test
    fun `genuine external value change updates text cleanly`() {
        var state = PercentPickerFieldState.initial(Percent.DEFAULT_TARGET)
        // E.g. loading a different course with 82.5% target
        state = state.syncExternalValue(Percent.ofBasisPoints(8250))
        assertEquals("82.5", state.field.text)
        assertEquals(TextRange(4), state.field.selection)
    }

    @Test
    fun `matching external sync preserves IME composition and selection`() {
        var state = PercentPickerFieldState.initial(Percent.ofBasisPoints(7000))
        val withComposition = TextFieldValue(
            text = "75.0",
            selection = TextRange(4),
            composition = TextRange(0, 4),
        )
        state = state.onValueChange(withComposition).first
        state = state.syncExternalValue(Percent.ofBasisPoints(7500))
        assertEquals("75.0", state.field.text)
        assertEquals(TextRange(4), state.field.selection)
        assertEquals(TextRange(0, 4), state.field.composition)
    }
}
