import { vi } from 'vitest';
import type { AttendanceSyncTransport } from './syncEngine';

export function makeNoopTransport(
  overrides: Partial<AttendanceSyncTransport> = {},
): AttendanceSyncTransport {
  return {
    hasLiveAttendance: async () => false,
    pullSemesters: vi.fn(async () => []),
    pullCourses: vi.fn(async () => []),
    pullPatterns: vi.fn(async () => []),
    pullSessions: vi.fn(async () => []),
    pullAccount: vi.fn(async () => null),
    upsertSemesters: vi.fn(async () => []),
    upsertCourses: vi.fn(async () => []),
    upsertPatterns: vi.fn(async () => []),
    upsertSessions: vi.fn(async () => []),
    upsertAccount: vi.fn(async (row) => ({
      client_updated_at: row.client_updated_at,
      revision: 1,
    })),
    ...overrides,
  };
}
