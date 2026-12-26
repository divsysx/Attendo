import { describe, expect, it } from 'vitest';
import { Glossary } from '../../core';
import {
  facultyOptionsFrom,
  filterFacultyOptions,
  isCustomInstructor,
  normalizeManualInstructor,
} from './facultyPickerHelper';

const sampleGlossary = new Glossary(
  new Map([
    ['DRB', 'Prof. D. R. Bhaskar'],
    ['AK', 'Dr. Ananya Kapoor'],
    ['RS', 'Prof. R. Sharma'],
    ['RS2', 'Prof. R. Sharma'],
    ['EMPTY', '   '],
  ]),
);

describe('facultyPickerHelper', () => {
  it('sorts options alphabetically by full name then code and drops blanks', () => {
    expect(facultyOptionsFrom(sampleGlossary)).toEqual([
      { code: 'AK', name: 'Dr. Ananya Kapoor' },
      { code: 'DRB', name: 'Prof. D. R. Bhaskar' },
      { code: 'RS', name: 'Prof. R. Sharma' },
      { code: 'RS2', name: 'Prof. R. Sharma' },
    ]);
  });

  it('filters by code case-insensitively', () => {
    const options = facultyOptionsFrom(sampleGlossary);
    expect(filterFacultyOptions(options, 'drb')).toEqual([
      { code: 'DRB', name: 'Prof. D. R. Bhaskar' },
    ]);
  });

  it('filters by partial name case-insensitively', () => {
    const options = facultyOptionsFrom(sampleGlossary);
    expect(filterFacultyOptions(options, 'ananya')).toEqual([
      { code: 'AK', name: 'Dr. Ananya Kapoor' },
    ]);
  });

  it('returns all options when query is blank', () => {
    const options = facultyOptionsFrom(sampleGlossary);
    expect(filterFacultyOptions(options, '   ')).toEqual(options);
  });

  it('returns empty list on unmatched query for custom manual flow', () => {
    const options = facultyOptionsFrom(sampleGlossary);
    expect(filterFacultyOptions(options, 'Grace Hopper')).toEqual([]);
  });

  it('detects custom instructors not in the directory', () => {
    const options = facultyOptionsFrom(sampleGlossary);
    expect(isCustomInstructor('', options)).toBe(false);
    expect(isCustomInstructor('   ', options)).toBe(false);
    expect(isCustomInstructor('prof. d. r. bhaskar', options)).toBe(false);
    expect(isCustomInstructor('Prof. Grace Hopper', options)).toBe(true);
  });

  it('normalizes manual input: blank to null and 120-char clamp', () => {
    expect(normalizeManualInstructor('')).toBeNull();
    expect(normalizeManualInstructor('   \t\n  ')).toBeNull();
    expect(normalizeManualInstructor('  Dr. Ada  ')).toBe('Dr. Ada');
    const longName = 'A'.repeat(150);
    const clamped = normalizeManualInstructor(`  ${longName}  `);
    expect(clamped).toHaveLength(120);
    expect(clamped).toBe('A'.repeat(120));
  });
});
