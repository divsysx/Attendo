import {
  Course,
  RecurringSaturdays,
  SectionSeeder,
  Semester,
  SessionPattern,
  TimetableBundleCodec,
  TimetableMigration,
  detectRollover,
  type IsoDate,
  type RolloverDecision,
  type TimetableBundle,
} from '../core';
import { initialSettings, readScope, scopeTables } from './attendanceScope';
import type { AttendoDb } from './db';

// Cached and downloaded editions must be at least as recent as the packaged timetable.
const BUNDLED_SEQUENCE = 2;
const REFRESH_GUARD_MS = 5_000;

export type TimetableRefreshResult =
  | { readonly kind: 'updated'; readonly bundle: TimetableBundle }
  | { readonly kind: 'up_to_date'; readonly sequence: number }
  | { readonly kind: 'not_modified' }
  | { readonly kind: 'rate_limited' }
  | { readonly kind: 'failed'; readonly reason: string };

export interface ApplyMigrationsInput {
  readonly section: string | null;
  readonly batch?: string | null;
  readonly pullBeforeMigration?: () => Promise<void>;
}

export interface ApplyMigrationsResult {
  readonly appliedToSequence: number;
  readonly appliedPlansCount: number;
  readonly summary: string | null;
}

export interface TimetableStoreOptions {
  readonly db: AttendoDb;
  readonly remoteUrl: string;
  readonly fallbackUrl?: string;
  readonly fetcher?: typeof fetch;
  readonly nowMs?: () => number;
}

export interface TimetableStore {
  load(): Promise<TimetableBundle | null>;
  getCurrent(): TimetableBundle | null;
  refreshIfDue(force?: boolean): Promise<TimetableRefreshResult>;
  effectiveForSemester(semester: Semester | null): TimetableBundle | null;
  evaluateRollover(currentSemester: Semester | null): Promise<RolloverDecision | null>;
  applyMigrationsIfNeeded(input: ApplyMigrationsInput): Promise<ApplyMigrationsResult>;
  isMigrationNoticeDismissed(noticeKey: string): Promise<boolean>;
  dismissMigrationNotice(noticeKey: string): Promise<void>;
}

export function createTimetableStore(options: TimetableStoreOptions): TimetableStore {
  const { db, remoteUrl } = options;
  const fallbackUrl = options.fallbackUrl ?? '/timetables/latest.json';
  const fetcher = options.fetcher ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const nowMs = options.nowMs ?? (() => Date.now());

  let currentBundle: TimetableBundle | null = null;
  let lastRefreshMs: number | undefined;
  let inFlight: Promise<TimetableRefreshResult> | undefined;

  async function loadFromCacheOrClear(): Promise<TimetableBundle | null> {
    const cached = await db.timetableCache.get('latest');
    if (!cached) return null;
    const decoded = await TimetableBundleCodec.decodeAndVerify(cached.rawJson, undefined, BUNDLED_SEQUENCE);
    if (!decoded.valid) {
      // H5: cache is missing or corrupt -> clear cache + ETag so next refresh gets a full 200
      await db.timetableCache.delete('latest');
      return null;
    }
    return { ...decoded.bundle, saturdayTransitions: cached.saturdayTransitions };
  }

  async function loadFallback(): Promise<TimetableBundle | null> {
    try {
      const resp = await fetcher(fallbackUrl);
      if (!resp.ok) return null;
      const raw = await resp.text();
      const decoded = await TimetableBundleCodec.decodeAndVerify(raw, undefined, BUNDLED_SEQUENCE);
      if (!decoded.valid) return null;
      return decoded.bundle;
    } catch {
      return null;
    }
  }

  async function refresh(): Promise<TimetableRefreshResult> {
    const now = nowMs();
    let cached = await db.timetableCache.get('latest');

    // H5: verify cache integrity before trusting its ETag
    if (cached) {
      const check = await TimetableBundleCodec.decodeAndVerify(cached.rawJson, undefined, BUNDLED_SEQUENCE);
      if (!check.valid) {
        await db.timetableCache.delete('latest');
        cached = undefined;
      }
    }

    const headers: Record<string, string> = {};
    if (cached?.etag) {
      headers['If-None-Match'] = cached.etag;
    }

    let raw: string;
    let etag: string | null;
    try {
      const resp = await fetcher(remoteUrl, { headers, cache: 'no-cache' });
      if (resp.status === 304) {
        if (!cached?.etag) return { kind: 'failed', reason: 'unexpected_304' };
        return { kind: 'not_modified' };
      }
      if (!resp.ok) return { kind: 'failed', reason: `http_${resp.status}` };
      raw = await resp.text();
      etag = resp.headers.get('ETag');
    } catch (err) {
      return { kind: 'failed', reason: err instanceof Error ? err.message : 'network_error' };
    }

    const decoded = await TimetableBundleCodec.decodeAndVerify(raw, undefined, BUNDLED_SEQUENCE);
    if (!decoded.valid) {
      return { kind: 'failed', reason: decoded.reason };
    }

    const currentSeq = currentBundle?.sequence ?? cached?.sequence ?? 0;

    // Keep the validator paired with the verified edition across page loads.
    if (decoded.bundle.sequence <= currentSeq) {
      if (decoded.bundle.sequence === currentSeq) {
        await db.timetableCache.put({
          id: 'latest',
          rawJson: cached?.rawJson ?? raw,
          saturdayTransitions: cached?.saturdayTransitions,
          etag,
          sequence: currentSeq,
          fetchedAtMs: now,
        });
      }
      return { kind: 'up_to_date', sequence: currentSeq };
    }

    // An established course can move to Saturday without a subject introduction.
    // Retain that observed change across refreshes, scoped to this semester only.
    const next = decoded.bundle;
    const saturdayTransitions = new Map<string, IsoDate>();
    if (currentBundle && currentBundle.termHint?.year === next.termHint?.year &&
        currentBundle.termHint?.type === next.termHint?.type) {
      const previous = currentBundle;
      const change = next.migrations.find(m => m.sequence > previous.sequence)?.effectiveFrom;
      const oldSections = RecurringSaturdays.sectionsOf(previous.bookings);
      for (const section of RecurringSaturdays.sectionsOf(next.bookings)) {
        const start = oldSections.has(section) ? TimetableMigration.saturdayCutover(previous, section) : change;
        if (start) saturdayTransitions.set(section, start);
      }
    }
    await db.timetableCache.put({
      id: 'latest',
      rawJson: raw,
      saturdayTransitions,
      etag,
      sequence: decoded.bundle.sequence,
      fetchedAtMs: now,
    });
    currentBundle = { ...next, saturdayTransitions };
    return { kind: 'updated', bundle: currentBundle };
  }

  async function refreshIfDue(force = false): Promise<TimetableRefreshResult> {
    // Only this page shares the guard. A reload always revalidates the stored ETag.
    if (inFlight) return inFlight;
    if (!force && lastRefreshMs !== undefined) {
      const elapsed = nowMs() - lastRefreshMs;
      if (elapsed >= 0 && elapsed < REFRESH_GUARD_MS) return { kind: 'rate_limited' };
    }
    inFlight = refresh().finally(() => {
      lastRefreshMs = nowMs();
      inFlight = undefined;
    });
    return inFlight;
  }

  return {
    async load(): Promise<TimetableBundle | null> {
      const cached = await loadFromCacheOrClear();
      if (cached) {
        currentBundle = cached;
        return cached;
      }
      // Production serves the fallback and OTA edition at the same URL. Count the
      // initial verified download as this page's check and retain its ETag.
      if (fallbackUrl === remoteUrl) {
        await refreshIfDue();
      } else {
        currentBundle = await loadFallback();
      }
      return currentBundle;
    },

    getCurrent(): TimetableBundle | null {
      return currentBundle;
    },

    refreshIfDue,

    // H6: term-aware bundle gating
    effectiveForSemester(semester: Semester | null): TimetableBundle | null {
      if (!currentBundle) return null;
      if (!semester || !currentBundle.termHint) return currentBundle;
      const bundledSem = currentBundle.termHint.toSemester();
      return semester.isSameTermAs(bundledSem) ? currentBundle : null;
    },

    // C8: fresh-install silent adoption vs chronological rollover prompt
    async evaluateRollover(currentSemester: Semester | null): Promise<RolloverDecision | null> {
      if (!currentBundle?.termHint) return null;
      const bundledSem = currentBundle.termHint.toSemester();
      const hasTrackedData = await db.courses.filter(c =>
        !c.archived && (c.semesterId === null || c.semesterId === currentSemester?.id),
      ).count() > 0;
      const decision = detectRollover(currentSemester, bundledSem, hasTrackedData);
      return decision.kind === 'RolloverRequired' ? decision : null;
    },

    // H7: pullBeforeMigration + skip-version multi-cutover migration
    async applyMigrationsIfNeeded(input: ApplyMigrationsInput): Promise<ApplyMigrationsResult> {
      if (!currentBundle) {
        return { appliedToSequence: 0, appliedPlansCount: 0, summary: null };
      }
      await input.pullBeforeMigration?.();
      const settings = await db.settings.get('singleton');
      const lastAppliedSeq = settings?.appliedTimetableSequence ?? 0;
      const scope = await readScope(db);
      const hint = currentBundle.termHint;
      if (scope.semester && hint && (hint.year !== scope.semester.year || hint.type !== scope.semester.type)) {
        return { appliedToSequence: lastAppliedSeq, appliedPlansCount: 0, summary: null };
      }

      const pendingCutovers = currentBundle.migrations
        .filter((m) => m.sequence > lastAppliedSeq)
        .sort((a, b) => a.sequence - b.sequence);

      let appliedPlansCount = 0;
      const summaries: string[] = [];

      if (pendingCutovers.length > 0 && input.section) {
        const courseRows = scope.active;
        const patternRows = scope.patterns;
        const courseCloudById = new Map<number, string | null>();
        for (const c of courseRows) {
          if (c.id !== undefined) courseCloudById.set(c.id, c.cloudId);
        }
        const courses = courseRows.map(
          (c) =>
            new Course({
              id: c.id ?? 0,
              semesterId: c.semesterId,
              name: c.name,
              code: c.code,
              colorArgb: c.colorArgb,
              archived: c.archived,
            }),
        );
        const patterns = patternRows.map(
          (p) =>
            new SessionPattern({
              id: p.id ?? 0,
              courseId: p.courseId,
              dayOfWeek: p.dayOfWeek,
              startHour: p.startHour,
              units: p.units,
              kind: p.kind,
              room: p.room,
              effectiveFrom: p.effectiveFrom,
              effectiveTo: p.effectiveTo,
            }),
        );
        const firstEffective = pendingCutovers[0]!.effectiveFrom;
        const seedPlan = SectionSeeder.plan(
          currentBundle.bookings,
          input.section,
          firstEffective,
          input.batch ?? null,
          currentBundle.subjects,
          undefined,
          code => TimetableMigration.effectiveFromFor(code, firstEffective, pendingCutovers),
          currentBundle.stemExceptions,
          TimetableMigration.saturdayCutover(currentBundle, input.section),
        );
        const composedRenames = TimetableMigration.composeRenames(pendingCutovers);
        const plan = TimetableMigration.plan(
          courses,
          patterns,
          seedPlan.proposals,
          firstEffective,
          composedRenames,
        );
        if (!plan.isEmpty) {
          appliedPlansCount = pendingCutovers.length;
          summaries.push(plan.summary);

          const ts = nowMs();
          const syncRow = await db.syncState.get('singleton');
          const ownerUserId = syncRow?.ownerUserId ?? '';
          const dayBefore = (iso: string): string => {
            const d = new Date(`${iso}T00:00:00Z`);
            d.setUTCDate(d.getUTCDate() - 1);
            return d.toISOString().slice(0, 10);
          };
          const slotKey = (p: { dayOfWeek: string; startHour: number; units: number; kind: string }) =>
            `${p.dayOfWeek}|${p.startHour}|${p.units}|${p.kind}`;

          await db.transaction(
            'rw',
            [...scopeTables(db), db.sessions, db.syncTombstones, db.syncState],
            async () => {
              const current = await readScope(db);
              for (const change of plan.changes) {
                if (!current.ids.has(change.courseId)) continue;
                if (change.isEmpty) continue;
                const parentCourseCloudId = courseCloudById.get(change.courseId) ?? null;
                if (change.renamed) {
                  await db.courses.update(change.courseId, {
                    code: change.toCode,
                    name: change.toName,
                    clientUpdatedAt: ts,
                  });
                }

                const insertedBySlot = new Map<string, { id: number; room: string | null }>();
                for (const added of change.added) {
                  const newId = (await db.patterns.add({
                    cloudId: null,
                    courseId: change.courseId,
                    dayOfWeek: added.dayOfWeek,
                    startHour: added.startHour,
                    units: added.units,
                    kind: added.kind,
                    room: added.room,
                    effectiveFrom: added.effectiveFrom,
                    effectiveTo: null,
                    clientUpdatedAt: ts,
                  })) as number;
                  insertedBySlot.set(slotKey(added), { id: newId, room: added.room });
                }

                for (const oldPat of change.retired) {
                  const replacement = insertedBySlot.get(slotKey(oldPat));
                  const oldSessions = await db.sessions
                    .where('patternId')
                    .equals(oldPat.id)
                    .toArray();
                  const cutoverPrev = dayBefore(plan.effectiveFrom);
                  const lastEffective =
                    cutoverPrev >= oldPat.effectiveFrom ? cutoverPrev : oldPat.effectiveFrom;

                  for (const s of oldSessions) {
                    if (s.id === undefined || s.courseId !== change.courseId) continue;
                    if (s.status === 'SCHEDULED' && s.date > lastEffective) {
                      if (s.cloudId) {
                        await db.syncTombstones.put({
                          cloudId: s.cloudId,
                          table: 'sessions',
                          userId: ownerUserId,
                          deletedAtMs: ts,
                          clientUpdatedAt: ts,
                          parentCloudId: parentCourseCloudId,
                        });
                      }
                      await db.sessions.delete(s.id);
                    } else if (
                      replacement &&
                      s.status !== 'SCHEDULED' &&
                      s.date >= plan.effectiveFrom
                    ) {
                      if (s.cloudId) {
                        await db.syncTombstones.put({
                          cloudId: s.cloudId,
                          table: 'sessions',
                          userId: ownerUserId,
                          deletedAtMs: ts,
                          clientUpdatedAt: ts,
                          parentCloudId: parentCourseCloudId,
                        });
                      }
                      await db.sessions.update(s.id, {
                        patternId: replacement.id,
                        room: replacement.room,
                        cloudId: null,
                        clientUpdatedAt: ts,
                      });
                    }
                  }

                  await db.patterns.update(oldPat.id, {
                    effectiveTo: lastEffective,
                    clientUpdatedAt: ts,
                  });
                }
              }

              const curSync = await db.syncState.get('singleton');
              if (curSync) {
                await db.syncState.put({
                  ...curSync,
                  lastWriteMillis: Math.max(curSync.lastWriteMillis, ts),
                });
              }
            },
          );
        }
      }

      if (settings) {
        await db.settings.update('singleton', { appliedTimetableSequence: currentBundle.sequence });
      } else {
        await db.settings.put({
          ...initialSettings(currentBundle),
          section: input.section,
          batch: input.batch ?? null,
          appliedTimetableSequence: currentBundle.sequence,
          dismissedMigrationNoticeKey: null,
        });
      }

      return {
        appliedToSequence: currentBundle.sequence,
        appliedPlansCount,
        summary: summaries.length > 0 ? summaries.join('; ') : null,
      };
    },

    async isMigrationNoticeDismissed(noticeKey: string): Promise<boolean> {
      const settings = await db.settings.get('singleton');
      return settings?.dismissedMigrationNoticeKey === noticeKey;
    },

    async dismissMigrationNotice(noticeKey: string): Promise<void> {
      const existing = await db.settings.get('singleton');
      if (existing) {
        await db.settings.put({ ...existing, dismissedMigrationNoticeKey: noticeKey });
      } else {
        await db.settings.put({
          ...initialSettings(currentBundle),
          appliedTimetableSequence: currentBundle?.sequence ?? null,
          dismissedMigrationNoticeKey: noticeKey,
        });
      }
    },
  };
}
