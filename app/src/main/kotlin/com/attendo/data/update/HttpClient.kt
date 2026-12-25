package com.attendo.data.update

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

sealed interface ConditionalTextResponse {
    data class Modified(val body: String, val etag: String?) : ConditionalTextResponse
    data object NotModified : ConditionalTextResponse
    data object Failed : ConditionalTextResponse
}

/**
 * One place that talks HTTP, and only ever small requests.
 *
 * Deliberately `HttpURLConnection` rather than OkHttp: the update system is the app's
 * first and only network client, and a dependency would be a second HTTP stack to keep
 * half of it unused. Text and file downloads are the only shapes needed, and the platform
 * client is fine at both.
 */
class HttpClient {

    /**
     * GETs [url] as text over HTTPS only, manually validating redirects and enforcing a byte cap.
     * Null on anything other than a valid HTTPS 200 response within [maxBytes].
     */
    suspend fun getText(url: String, maxBytes: Int = MAX_BUNDLE_BYTES): String? =
        when (val response = getConditionalText(url = url, etag = null, maxBytes = maxBytes)) {
            is ConditionalTextResponse.Modified -> response.body
            ConditionalTextResponse.NotModified, ConditionalTextResponse.Failed -> null
        }

    /**
     * HTTPS-only, redirect-safe conditional GET with `If-None-Match` and a byte cap.
     *
     * Rejects any non-HTTPS initial URL or redirect target, follows at most [MAX_REDIRECTS]
     * hops manually, and returns [ConditionalTextResponse.Failed] on any protocol, size, or
     * transport error.
     */
    suspend fun getConditionalText(
        url: String,
        etag: String? = null,
        maxBytes: Int = MAX_BUNDLE_BYTES,
    ): ConditionalTextResponse = withContext(Dispatchers.IO) {
        runCatching {
            var currentUrl = URL(url)
            var hops = 0
            while (hops <= MAX_REDIRECTS) {
                if (!currentUrl.protocol.equals("https", ignoreCase = true)) {
                    return@runCatching ConditionalTextResponse.Failed
                }
                val connection = open(currentUrl.toString(), followRedirects = false)
                if (!etag.isNullOrBlank() && hops == 0) {
                    connection.setRequestProperty("If-None-Match", etag)
                }
                try {
                    val code = connection.responseCode
                    if (code == HttpURLConnection.HTTP_NOT_MODIFIED) {
                        return@runCatching ConditionalTextResponse.NotModified
                    }
                    if (code in REDIRECT_CODES) {
                        val location = connection.getHeaderField("Location")?.trim()
                            ?.takeIf { it.isNotEmpty() }
                            ?: return@runCatching ConditionalTextResponse.Failed
                        currentUrl = URL(currentUrl, location)
                        hops++
                        continue
                    }
                    if (code != HttpURLConnection.HTTP_OK) {
                        return@runCatching ConditionalTextResponse.Failed
                    }
                    val contentLength = connection.contentLengthLong
                    if (contentLength > maxBytes) {
                        return@runCatching ConditionalTextResponse.Failed
                    }
                    val out = ByteArrayOutputStream()
                    connection.inputStream.buffered().use { input ->
                        val buffer = ByteArray(16 * 1024)
                        var total = 0
                        while (true) {
                            val read = input.read(buffer)
                            if (read == -1) break
                            total += read
                            if (total > maxBytes) {
                                return@runCatching ConditionalTextResponse.Failed
                            }
                            out.write(buffer, 0, read)
                        }
                    }
                    val nextEtag = connection.getHeaderField("ETag")?.trim()?.ifBlank { null }
                    return@runCatching ConditionalTextResponse.Modified(
                        body = out.toString(Charsets.UTF_8.name()),
                        etag = nextEtag,
                    )
                } finally {
                    connection.disconnect()
                }
            }
            ConditionalTextResponse.Failed
        }.getOrDefault(ConditionalTextResponse.Failed)
    }

    /**
     * Downloads [url] to [target] over HTTPS only, manually checking every redirect hop and
     * capping total bytes at [maxBytes]. Returns false on any failure — a half-written [target] is
     * deleted before returning, so an interrupted or rejected download never leaves a file behind.
     */
    suspend fun download(
        url: String,
        target: File,
        maxBytes: Long = MAX_APK_BYTES,
        onProgress: suspend (bytesRead: Long, total: Long?) -> Unit,
    ): Boolean = withContext(Dispatchers.IO) {
        runCatching {
            var currentUrl = URL(url)
            var hops = 0
            while (hops <= MAX_REDIRECTS) {
                if (!currentUrl.protocol.equals("https", ignoreCase = true)) {
                    target.delete()
                    return@runCatching false
                }
                val connection = open(currentUrl.toString(), followRedirects = false)
                try {
                    val code = connection.responseCode
                    if (code in REDIRECT_CODES) {
                        val location = connection.getHeaderField("Location")?.trim()
                            ?.takeIf { it.isNotEmpty() }
                            ?: run {
                                target.delete()
                                return@runCatching false
                            }
                        currentUrl = URL(currentUrl, location)
                        hops++
                        continue
                    }
                    if (code != HttpURLConnection.HTTP_OK) {
                        target.delete()
                        return@runCatching false
                    }
                    val total = connection.contentLengthLong.takeIf { it > 0 }
                    if (total != null && total > maxBytes) {
                        target.delete()
                        return@runCatching false
                    }
                    target.parentFile?.mkdirs()
                    target.outputStream().use { out ->
                        connection.inputStream.buffered().use { input ->
                            val buffer = ByteArray(64 * 1024)
                            var read: Int
                            var soFar = 0L
                            while (input.read(buffer).also { read = it } != -1) {
                                soFar += read
                                if (soFar > maxBytes) {
                                    throw IllegalStateException("APK download exceeded $maxBytes bytes")
                                }
                                out.write(buffer, 0, read)
                                onProgress(soFar, total)
                            }
                        }
                    }
                    return@runCatching true
                } catch (t: Throwable) {
                    target.delete()
                    return@runCatching false
                } finally {
                    connection.disconnect()
                }
            }
            target.delete()
            false
        }.getOrElse {
            target.delete()
            false
        }
    }

    private fun open(url: String, followRedirects: Boolean = true): HttpURLConnection {
        val connection = URL(url).openConnection() as HttpURLConnection
        connection.connectTimeout = TIMEOUT_MS
        connection.readTimeout = TIMEOUT_MS
        connection.instanceFollowRedirects = followRedirects
        // GitHub's API refuses requests without a User-Agent; this identifies the app
        // without saying anything about the student using it.
        connection.setRequestProperty("User-Agent", USER_AGENT)
        return connection
    }

    private companion object {
        val TIMEOUT_MS: Int = 15_000
        const val USER_AGENT: String = "Attendo-Android"
        const val MAX_REDIRECTS: Int = 5
        const val MAX_BUNDLE_BYTES: Int = 2 * 1024 * 1024
        const val MAX_APK_BYTES: Long = 200L * 1024L * 1024L
        val REDIRECT_CODES: Set<Int> = setOf(301, 302, 303, 307, 308)
    }
}
