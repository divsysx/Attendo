package com.attendo.core.json

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Deterministic canonical JSON renderer shared by backup checksums and signed timetable bundles.
 *
 * Renders [JsonElement] with object keys sorted in UTF-16 code-unit order (`String.compareTo`,
 * matching JavaScript's default lexicographic comparison for WebCrypto parity), zero insignificant
 * whitespace, and raw numeric/boolean tokens preserved verbatim without re-parsing.
 */
object CanonicalJson {

    fun stringify(element: JsonElement): String =
        StringBuilder().also { write(it, element) }.toString()

    private fun write(out: StringBuilder, element: JsonElement) {
        when (element) {
            is JsonObject -> {
                out.append('{')
                element.entries
                    .sortedBy { it.key }
                    .forEachIndexed { index, (key, value) ->
                        if (index > 0) out.append(',')
                        out.append(Json.encodeToString(JsonPrimitive.serializer(), JsonPrimitive(key)))
                        out.append(':')
                        write(out, value)
                    }
                out.append('}')
            }

            is JsonArray -> {
                out.append('[')
                element.forEachIndexed { index, value ->
                    if (index > 0) out.append(',')
                    write(out, value)
                }
                out.append(']')
            }

            JsonNull -> out.append("null")

            is JsonPrimitive ->
                if (element.isString) {
                    out.append(Json.encodeToString(JsonPrimitive.serializer(), element))
                } else {
                    out.append(element.content)
                }
        }
    }
}
