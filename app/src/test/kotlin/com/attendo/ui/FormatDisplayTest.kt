package com.attendo.ui

import com.attendo.core.model.Percent
import org.junit.Assert.assertEquals
import org.junit.Test

class FormatDisplayTest {

    @Test
    fun `Percent display defaults to two decimals with trailing zeros stripped`() {
        assertEquals("—", (null as Percent?).display())
        assertEquals("60%", Percent.ofRatio(3, 5).display())
        assertEquals("63.33%", Percent.ofRatio(19, 30).display())
        assertEquals("69.23%", Percent.ofRatio(9, 13).display())
        assertEquals("75.54%", Percent.ofBasisPoints(7554).display())
        assertEquals("82.5%", Percent.ofPercent(82.5).display())
        assertEquals("100%", Percent.FULL.display())
    }
}
