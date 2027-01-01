<p align="center">
  <img src="assets/logo.svg" width="96" height="96" alt="Attendo ledger and checkmark">
</p>

<h1 align="center">Attendo</h1>

<p align="center">Hour-weighted attendance ledger, live campus room radar, and timetable engine for Faculty of Technology, University of Delhi.</p>

<p align="center">
  <a href="#android"><img src="https://img.shields.io/badge/Android-v1.3%20preview-0B0D10?style=flat" alt="Android v1.3 preview" height="20"></a>
  <a href="https://attendo-web.pages.dev"><img src="https://img.shields.io/badge/Web-Cloudflare%20Pages-475569?style=flat" alt="Attendo Web on Cloudflare Pages" height="20"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-0B0D10?style=flat" alt="MIT license" height="20"></a>
</p>

<p align="center">
  <a href="https://github.com/divsysx/Attendo/releases/download/v1.2/Attendo-1.2.apk">Download v1.2 APK</a> ·
  <a href="#verify-the-apk">SHA-256 checksum</a> ·
  <a href="https://www.virustotal.com/gui/file/ec4dba6e3ddf8778b7d0c82124daac9e12f208ea67023c79ebec9ab857a5c894/detection">VirusTotal · 0 detections at release</a> ·
  <a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium%3A%2F%2Fadd%2Fhttps%3A%2F%2Fgithub.com%2Fdivsysx%2FAttendo">Track with Obtainium</a>
</p>

**Obsidian Ink v1.3 and [Attendo Web](https://attendo-web.pages.dev) are in preview.** The APK, checksum and scan above are for [Android v1.2](https://github.com/divsysx/Attendo/releases/tag/v1.2), the latest published build.

## Hour-weighted ledger

**Attendance = hours attended ÷ hours held.** A two-hour lab carries twice the weight of a one-hour lecture. Leave the lab after the first hour and you still get credit for 1 of 2 hours.

| Class | Attended | Held | Attendance |
| --- | ---: | ---: | ---: |
| Lecture | 1 h | 1 h | 100% |
| Lab | 1 h | 2 h | 50% |
| **Overall** | **2 h** | **3 h** | **66.67%** |

A simple average gives 75% because it weights both classes equally. The lab accounts for two thirds of the teaching time, so the correct total is 66.67%.

Only held classes count. Cancelled classes and sessions awaiting review add zero hours to both totals. With no held hours, the percentage is undefined.

Targets use integer basis points, so 75.54% is stored as `7554`. Both clients check the target before rounding for display.

```text
surplus = hours_attended × 10,000 − target_basis_points × hours_held
```

Android computes the surplus with 64-bit integers (`Long`). Web uses `BigInt`. A negative result means you are below target. For example, 5,999 out of 8,000 hours is 74.9875%. A 75% target requires 6,000 hours.

## Android and Web

| Layer | Android | Attendo Web |
| --- | --- | --- |
| Interface | Kotlin and Jetpack Compose | React and TypeScript, installable PWA |
| Local storage | Room on SQLite | IndexedDB through Dexie |
| Sign-in | Optional | GitHub required |
| Domain rules | [Kotlin core](core/src/main/kotlin/com/attendo/core/) | [TypeScript core](web/src/core/) |

Android and Web implement the same offline-first sync protocol. Each client saves edits locally, pulls remote changes, then sends pending writes to Supabase. Only a strictly newer timestamp replaces a record. Deletions sync as timestamped tombstones.

Both clients derive a recurring session's UUIDv5 from the pattern's cloud UUID and the ISO date, joined by a pipe (`patternCloudId|YYYY-MM-DD`). Two devices generating the same class independently arrive at the same ID. Day review and bulk marking stay within the active semester.

### Signed over-the-air timetable updates

The **Even Semester 2026–27** timetable covers 1 January through 30 April 2027. It includes all 17 sections for **1st–3rd Year**. The 4th Year timetable will arrive via an over-the-air update. Only first-year sections have regular Saturday classes in this edition.

On Android, upgrade from v1.2 to v1.3 to use the 8 AM slots. If you have attendance from the Odd semester, Attendo prompts you to export your records before switching terms. You can defer the switch.

Attendo checks [`latest.json`](timetables/latest.json) automatically for OTA revisions. Each client verifies the ECDSA P-256 signature with SHA-256 against a pinned public key, validates the bundle and accepts only a newer sequence.

A room change applies from the revision’s effective date. Earlier marks stay intact, and the update requires no APK reinstall. Android ships [CSV fallbacks](app/src/main/assets/), and the Web build includes the signed bundle. Both retain a local timetable for offline use.

Attendo reads Saturday classes from your section’s active timetable. When a revision introduces Saturday teaching, classes start on or after its effective date. Earlier Saturdays stay unchanged, and holidays still take precedence. **Settings → Working Saturdays** is available only for sections without regular Saturday classes.

### Live campus room radar

Browse Monday through Saturday, 8 AM–6 PM. Select an hour to find scheduled vacancies or open a room to see its free and busy periods for the week.

The timetable gives scheduled occupancy. Students can report a room in use, a cancellation or a move, then confirm or dispute each other's reports. Live reports and polls require a connection.

### Privacy and accounts

On Android, the ledger, timetable, room lookup and file exports work offline without an account. Link GitHub to sync across devices. Web requires GitHub sign-in to open the synced account.

Attendo uses an opaque user ID for ownership and sync. Only Settings → Account shows your GitHub username, read in memory from the active Supabase Auth session. Attendo never copies your GitHub username, email, avatar or other profile data into attendance records, community data, backups or exports. Your optional display name is set separately in Settings.

Android uses Firebase Analytics for aggregate usage and update events. Attendance records, course names, room searches and backup contents stay out of analytics.

### Backups and exports

- **[JSON v2](docs/backup-format.md)** carries courses, patterns, sessions, semesters, calendar and preferences. Restore verifies the canonical payload's SHA-256 checksum before migration or replacement. You can undo the last restore from a local safety copy.
- **Vector PDF** gives a printable semester record with course totals and individual classes. Download it directly from Web or save it with Android's file picker.
- **CSV** exports one row per class. Text fields beginning with spreadsheet formula triggers are prefixed with an apostrophe.

## Installation

### Android

1. Download the APK from [GitHub Releases](https://github.com/divsysx/Attendo/releases) on Android 8.0 or later.
2. Open the file and allow installation from your browser or file manager if Android asks.
3. Open Attendo, choose your section and lab batch, then review the proposed courses before adding them.

For updates, use **Settings → Updates** or [track Attendo with Obtainium](https://apps.obtainium.imranr.dev/redirect?r=obtainium%3A%2F%2Fadd%2Fhttps%3A%2F%2Fgithub.com%2Fdivsysx%2FAttendo). To add it manually, paste `https://github.com/divsysx/Attendo` into Obtainium.

#### Verify the APK

The [v1.2 release notes](https://github.com/divsysx/Attendo/releases/tag/v1.2) report **0 VirusTotal detections at publication**. Compare the SHA-256 of `Attendo-1.2.apk` with the value below.

```sh
shasum -a 256 Attendo-1.2.apk
```

```text
ec4dba6e3ddf8778b7d0c82124daac9e12f208ea67023c79ebec9ab857a5c894
```

### Attendo Web

Open <https://attendo-web.pages.dev> and sign in with GitHub. To sync an existing Android ledger, use the same account on both devices.

- **iPhone or iPad** · Open [Attendo Web](https://attendo-web.pages.dev) in Safari, tap **Share → Add to Home Screen**, then tap **Add**.
- **Desktop** · Open [Attendo Web](https://attendo-web.pages.dev) in Chrome or Edge, select the install icon in the address bar and confirm **Install**.

## Build from source

### Android build

Use JDK 17 and Android SDK Platform 35. Run the Gradle wrapper from the repository root.

```sh
./gradlew :core:test :app:testDebugUnitTest :app:assembleDebug
```

Gradle writes the APK to `app/build/outputs/apk/debug/app-debug.apk`. For sync and Community, set `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` in the root `local.properties`.

### Web build

Use Node.js 24 LTS and npm. Copy [`.env.example`](web/.env.example) to `web/.env.local` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. Configure the GitHub provider in Supabase Auth and allow the Vite origin's `/auth/callback` redirect.

```sh
cd web
npm ci
npm run dev
```

Open the local URL printed by Vite. Run the production checks from `web/`.

```sh
npm test && npm run typecheck && npm run build && npm run verify:spa
```

Deploy `web/dist/` to Cloudflare Pages. Leave out `404.html` so Pages serves the app shell for client routes and the OAuth callback.

## Contributors

[Divyansh Sharma](https://github.com/divsysx) maintains Attendo. [Shubham Prasad](https://github.com/Shu6hamPrasad) contributed code, ideas and testing. [Adrija Roy](https://github.com/anshuroy11012007-hash) contributed testing and feedback.

[MIT license](LICENSE)
