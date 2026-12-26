import type { Glossary } from '../../core';

export const MAX_INSTRUCTOR_LENGTH = 120;

export interface FacultyOption {
  code: string;
  name: string;
}

/**
 * Converts a timetable faculty Glossary into a sorted list of `{ code, name }` options,
 * ordered case-insensitively by full name and tie-broken by code. Blank names are dropped.
 */
export function facultyOptionsFrom(glossary: Glossary | null | undefined): FacultyOption[] {
  if (!glossary) return [];
  const options: FacultyOption[] = [];
  for (const [code, name] of glossary.entries.entries()) {
    const trimmedName = name.trim();
    const trimmedCode = code.trim();
    if (trimmedName.length > 0) {
      options.push({ code: trimmedCode, name: trimmedName });
    }
  }
  options.sort((a, b) => {
    const byName = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    if (byName !== 0) return byName;
    return a.code.toLowerCase().localeCompare(b.code.toLowerCase());
  });
  return options;
}

/**
 * Case-insensitive substring match against either full name or faculty code.
 * Blank queries return the full list untouched.
 */
export function filterFacultyOptions(
  options: readonly FacultyOption[],
  query: string,
): FacultyOption[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return [...options];
  return options.filter(
    (opt) => opt.name.toLowerCase().includes(needle) || opt.code.toLowerCase().includes(needle),
  );
}

/**
 * True when `current` is non-blank and does not match any directory professor's full name
 * (case-insensitively), used to pre-fill the manual entry step.
 */
export function isCustomInstructor(
  current: string,
  options: readonly FacultyOption[],
): boolean {
  const trimmed = current.trim();
  if (trimmed.length === 0) return false;
  const lower = trimmed.toLowerCase();
  return !options.some((opt) => opt.name.toLowerCase() === lower);
}

/**
 * Trims and clamps a manually entered instructor name to 120 characters,
 * returning `null` when blank.
 */
export function normalizeManualInstructor(raw: string): string | null {
  const trimmed = raw.trim();
  return trimmed.length === 0 ? null : trimmed.slice(0, MAX_INSTRUCTOR_LENGTH);
}
