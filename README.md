<p align="center">
  <img src="assets/logo.svg" width="96" height="96" alt="Attendo ledger and checkmark">
</p>

<h1 align="center">Attendo</h1>

<p align="center">Track attendance by the hour, plan your semester and find free rooms at the Faculty of Technology, University of Delhi.</p>

<p align="center">
  <a href="https://attendo-web.pages.dev"><img src="https://img.shields.io/badge/Web-Open%20PWA-1F242D?style=flat" alt="Open Attendo Web" height="20"></a>
  <a href="https://github.com/divsysx/Attendo/releases/tag/v1.3"><img src="https://img.shields.io/badge/Android-v1.3-0B0D10?style=flat" alt="Android v1.3 release notes" height="20"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-475569?style=flat" alt="MIT license" height="20"></a>
</p>

<p align="center">
  <a href="https://attendo-web.pages.dev">Open Attendo Web</a> ·
  <a href="https://github.com/divsysx/Attendo/releases/download/v1.3/Attendo-1.3.apk">Download Android v1.3</a> ·
  <a href="#verify-the-apk">Verify the APK</a> ·
  <a href="https://divsysx.github.io/Attendo/">Project site</a> ·
  <a href="https://divsysx.github.io/Attendo/privacy/">Privacy</a> ·
  <a href="https://divsysx.github.io/Attendo/terms/">Terms</a>
</p>

> **Attendo is an unofficial, student-built tool for personal reference and convenience only.** Its records and exports are not official proof of attendance and are not binding on the university. Attendo is not affiliated with or endorsed by the University of Delhi (UoD) or its Faculty of Technology (FoT) in any way.

## Installation

### Attendo Web

[Attendo Web](https://attendo-web.pages.dev) is live. **GitHub OAuth is required on Web.** To sync an existing Android ledger, open **Settings → Account** on Android, connect your GitHub account and tap **Sync now**. Use the same account on Web.

You can use the progressive web app (PWA) in a browser or install it.

- **iPhone or iPad** — In Safari, choose **Share → Add to Home Screen → Add**.
- **Android** — In Chrome, choose **Install app** or **Add to Home screen** from the browser menu.
- **Desktop** — In Chrome or Edge, select the install icon in the address bar and confirm.

On desktop, use the weekly timetable to review a class. Select a session and press `P` for present or `A` for absent. Press `?` to open the keyboard shortcut guide.

After the first online sign-in, a service worker caches the app shell and IndexedDB stores your ledger. Offline edits sync when you reconnect. Let pending changes sync before signing out. Web sign-out clears private data from that browser.

### Android

Android 8.0 (API 26) or later is required. The ledger, timetable and scheduled room lookup work offline without an account. GitHub sign-in enables cross-device attendance sync.

1. Download [Attendo-1.3.apk](https://github.com/divsysx/Attendo/releases/download/v1.3/Attendo-1.3.apk) from [Attendo 1.3 (4)](https://github.com/divsysx/Attendo/releases/tag/v1.3) and [verify the file](#verify-the-apk).
2. Open the APK and allow installation from your browser or file manager if Android asks. To upgrade, install it over your existing release.
3. Choose your section and batch. Review instructors and timetable clashes as you select courses. Consecutive hours with the same clash appear as one time range.

#### Verify the APK

Run this command in the download directory on macOS or Linux with `shasum` installed.

```sh
shasum -a 256 Attendo-1.3.apk
```

The SHA-256 digest for **v1.3 (version code 4)** must match exactly.

```text
e7185b5b0648cc53daa0f26c78a85ee4b282368f574fa525096bf4205f51f12d
```

If the digest differs, do not install the file. [View this APK on VirusTotal](https://www.virustotal.com/gui/file/e7185b5b0648cc53daa0f26c78a85ee4b282368f574fa525096bf4205f51f12d).

#### Android updates and Obtainium

For direct APK installations, open **Settings → Updates → Check for updates** just above **About**. Alternatively, [add Attendo to Obtainium](https://apps.obtainium.imranr.dev/redirect?r=obtainium%3A%2F%2Fadd%2Fhttps%3A%2F%2Fgithub.com%2Fdivsysx%2FAttendo) or paste `https://github.com/divsysx/Attendo` into **Add app** in [Obtainium](https://github.com/ImranR98/Obtainium). Obtainium tracks APK releases. Timetable revisions arrive separately.

## Even Semester 2026–27

The timetable runs from **1 January 2027** through **30 April 2027**. Edition `2027-even-r1` (sequence 2) covers all 17 first-, second- and third-year sections. Of its 512 bookings, 25 start at 8 AM. Fourth-year sections will arrive over the air (OTA) once the faculty releases their timetable.

- **TimeGrid** covers Monday through Saturday, **8 AM–6 PM**. The ten one-hour slots start on the hour from 8 AM through 5 PM. A class can span consecutive slots until 6 PM.
- **Saturdays** follow your section’s timetable from the effective date. Only the six first-year sections have regular Saturday classes this semester. Other sections can select individual dates in **Settings → Working Saturdays**. Holidays take precedence.
- Each room’s **ten-hour timeline** shows scheduled free and busy periods. Community reports and polls add student observations. The server uses Indian Standard Time (IST, `Asia/Kolkata`) for campus dates, report expiry and poll deadlines.
- **Semester rollover** prompts students with an existing Odd-semester ledger to export records before switching. You can defer the switch. Fresh installations start with the new term.

### Signed over-the-air timetable updates

Android checks [the signed bundle on GitHub](https://raw.githubusercontent.com/divsysx/Attendo/main/timetables/latest.json) on launch and foreground return. Web checks [its deployed copy](https://attendo-web.pages.dev/timetables/latest.json) on page load. The Web build copies [`timetables/latest.json`](timetables/latest.json) into the PWA, so publishing a new Web timetable requires deploying the updated build.

Both clients send `If-None-Match` when they have an ETag. A `304 Not Modified` keeps the verified edition. Each client suppresses duplicate automatic checks for five seconds in memory. A new process or page starts a fresh check.

Each client verifies the signature (ECDSA P-256 with SHA-256) against a pinned public key, validates the schema and accepts only a newer sequence. If a check fails, the current timetable stays in use. Android also ships [CSV fallbacks](app/src/main/assets/). Mid-semester revisions preserve attendance already recorded and apply schedule changes from the revision’s effective date. No APK reinstall is required.

## Attendance and targets

Both clients default to **Obsidian Ink** (dark). Choose **Warm Paper** (light) or follow the system theme in Settings. Use the information buttons for details about a setting.

**Attendance = hours attended ÷ hours held.** A two-hour lab carries twice the weight of a one-hour lecture.

| Class | Attended | Held | Attendance |
| --- | ---: | ---: | ---: |
| Lecture | 1 h | 1 h | 100% |
| Lab | 1 h | 2 h | 50% |
| **Overall** | **2 h** | **3 h** | **66.67%** |

Cancelled and unreviewed classes contribute zero hours. With no held hours, the percentage is undefined.

Type an overall or course target with **up to two decimal places**. For example, 75.54% is stored as 7,554 basis points. The slider moves in whole percentage points on Android and half points on Web. Both clients compare the exact totals before rounding for display.

```text
surplus = hours_attended × 10,000 − target_basis_points × hours_held
```

A negative surplus means the target is unmet. For example, 5,999 of 8,000 hours is 74.9875%. A 75% target requires 6,000 hours.

## Backups and exports

Open **Data & backup** to save a copy of your records.

- **Vector PDF** — Choose **Export semester record (PDF)** for course totals and individual classes. Web downloads the file directly. Android opens the system file picker. Web may need a connection to fetch a missing font on first use.
- **Formula-safe CSV** — Export one row per class. Text fields beginning with spreadsheet formula triggers such as `=`, `+`, `-` or `@` get a leading apostrophe.
- **[JSON v2](docs/backup-format.md)** — Move courses, patterns, sessions, semesters, calendar and preferences between clients. Restore verifies the canonical payload’s SHA-256 checksum before migration or replacement. A local safety copy lets you undo the last restore.

## Architecture and privacy

| Layer | Android | Web |
| --- | --- | --- |
| Interface | Kotlin and Jetpack Compose | React and TypeScript PWA |
| Local storage | Room over SQLite | Dexie over IndexedDB |
| Domain rules | [Kotlin core](core/src/main/kotlin/com/attendo/core/) | [TypeScript core](web/src/core/) |
| Exact attendance arithmetic | 64-bit `Long` | `BigInt` |
| GitHub OAuth | Optional | Required, with PKCE |

Both clients save edits locally, pull remote changes and push pending writes to Supabase. Row-level security scopes attendance records to the linked account. A strictly newer timestamp wins. Timestamped deletions propagate across devices. Recurring sessions use a deterministic UUIDv5 derived from `patternCloudId|YYYY-MM-DD` so two devices generate the same ID.

Attendo uses an opaque Supabase user ID for ownership. **Settings → Account** reads your GitHub username in memory from the active Auth session. Attendo stores no GitHub profile fields or email in attendance or Community records, settings, analytics, backups or exports. Supabase Auth manages the sign-in session separately. The display name you enter yourself is a synced preference.

**Clear all Attendo data** in Data & backup removes the local copy. **Settings → Account → Delete cloud attendance data** removes the synced attendance copy and keeps the local ledger.

Android uses Firebase Analytics for aggregate usage and app-update events. Attendance, course names, room searches and backup contents stay out of analytics. See the [privacy policy](https://divsysx.github.io/Attendo/privacy/) for storage and deletion controls.

## Build from source

### Android build

Use JDK 17 and Android SDK Platform 35. Run the wrapper from the repository root.

```sh
./gradlew :core:test :app:testDebugUnitTest :app:assembleDebug
```

The debug APK is at `app/build/outputs/apk/debug/app-debug.apk`. Debug builds use a separate signing key. Export a backup before switching builds. For sync and Community, set `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` in the root `local.properties` and allow `com.attendo://login-callback` in Supabase Auth.

### Web build

Use Node.js 24 LTS and npm. Copy [`.env.example`](web/.env.example) to `web/.env.local` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. Enable GitHub OAuth in Supabase Auth and allow the Vite origin’s `/auth/callback` redirect.

```sh
cd web
npm ci
npm run dev
```

Open the URL printed by Vite. Run the production checks from `web/`.

```sh
npm test && npm run typecheck && npm run build && npm run verify:spa
```

Deploy `web/dist/` to Cloudflare Pages. Omit `404.html` so Pages serves the app shell for client routes and the OAuth callback.

## Contributors and license

[Divyansh Sharma](https://github.com/divsysx) maintains Attendo. [Shubham Prasad](https://github.com/Shu6hamPrasad) contributed code, ideas and testing. [Adrija Roy](https://github.com/anshuroy11012007-hash) contributed testing and feedback.

The [MIT license](LICENSE) permits reuse, modification and distribution with the copyright and permission notices included. The software comes without warranty.
