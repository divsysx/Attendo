package com.attendo.core.json

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Test

class CanonicalJsonTest {

    @Test
    fun `sorts object keys recursively in UTF-16 code-unit order without whitespace`() {
        val raw = """
            {
              "z": 1,
              "a": { "d": true, "b": "hello", "c": [3, 1, 2] },
              "B": null
            }
        """.trimIndent()
        val parsed = Json.parseToJsonElement(raw)

        // 'B' (0x0042) < 'a' (0x0061) < 'z' (0x007A) in UTF-16 code units.
        assertEquals(
            """{"B":null,"a":{"b":"hello","c":[3,1,2],"d":true},"z":1}""",
            CanonicalJson.stringify(parsed),
        )
    }

    @Test
    fun `preserves raw numeric tokens verbatim`() {
        val raw = """{"n": 7500, "e": 1e3, "f": 0.50}"""
        val parsed = Json.parseToJsonElement(raw)

        assertEquals(
            """{"e":1e3,"f":0.50,"n":7500}""",
            CanonicalJson.stringify(parsed),
        )
    }
}
