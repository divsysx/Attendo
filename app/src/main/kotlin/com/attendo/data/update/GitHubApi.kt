package com.attendo.data.update

import com.attendo.core.update.GitHubReleaseParser
import com.attendo.core.update.UpdateManifest

/**
 * Reads Attendo's releases from the GitHub API — the structured, official source the
 * Direct APK update channel is built on. No HTML is scraped anywhere.
 *
 * The endpoint of record is `GET /repos/{owner}/{repo}/releases/latest`, which never
 * returns a draft or a pre-release: exactly the Stable channel's promise, for free.
 * A future Beta channel reads `releases` and filters by a prerelease flag — the same
 * client, a different call, which is all the architecture needs to leave open.
 */
class GitHubApi(
    private val http: HttpClient = HttpClient(),
    private val owner: String = OWNER,
    private val repo: String = REPO,
) {

    /**
     * The latest Stable release, with its checksum attached when one was published.
     *
     * Every failure is null rather than an exception. A student offline, GitHub down, a
     * malformed response — all of it is "no update available", because none of it is
     * something an attendance app should put on screen.
     */
    suspend fun latestRelease(): UpdateManifest? {
        val body = http.getText("$API_BASE/$owner/$repo/releases/latest") ?: return null
        val parsed = GitHubReleaseParser.parseLatest(body).getOrNull() ?: return null
        return withChecksum(parsed)
    }

    /**
     * Fetches the release's `.sha256` sidecar asset when the release published one, and
     * fails closed (`null`) if a published sidecar cannot be fetched or parsed. Legacy
     * releases that published no `.sha256` asset (e.g. Attendo 1.0) pass through unchanged.
     */
    private suspend fun withChecksum(manifest: UpdateManifest): UpdateManifest? {
        val assetUrl = manifest.checksumAssetUrl ?: return manifest
        val body = http.getText(assetUrl) ?: return null
        val digest = GitHubReleaseParser.parseSha256(body) ?: return null
        return manifest.copy(apkSha256 = digest)
    }

    private companion object {
        const val API_BASE: String = "https://api.github.com/repos"
        const val OWNER: String = "divsysx"
        const val REPO: String = "Attendo"
    }
}
