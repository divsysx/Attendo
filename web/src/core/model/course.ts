import { Percent } from './percent';
import type { Semester } from './semester';

export type SessionKindName = 'LECTURE' | 'PRACTICAL' | 'TUTORIAL';

export const SessionKind = {
  LECTURE: 'LECTURE' as const,
  PRACTICAL: 'PRACTICAL' as const,
  TUTORIAL: 'TUTORIAL' as const,
  entries: ['LECTURE', 'PRACTICAL', 'TUTORIAL'] as readonly SessionKindName[],

  ordinal(kind: SessionKindName): number {
    switch (kind) {
      case 'LECTURE':
        return 0;
      case 'PRACTICAL':
        return 1;
      case 'TUTORIAL':
        return 2;
    }
  },

  timetableTag(kind: SessionKindName): string {
    switch (kind) {
      case 'LECTURE':
        return '';
      case 'PRACTICAL':
        return ' (P)';
      case 'TUTORIAL':
        return ' (T)';
    }
  },
} as const;

export interface CourseInit {
  id?: number;
  name: string;
  code: string;
  instructor?: string | null;
  targetPercent?: Percent;
  colorArgb?: number;
  archived?: boolean;
  semesterId?: number | null;
}

export class Course {
  readonly id: number;
  readonly name: string;
  readonly code: string;
  readonly instructor: string | null;
  readonly targetPercent: Percent;
  readonly colorArgb: number;
  readonly archived: boolean;
  readonly semesterId: number | null;

  constructor(init: CourseInit) {
    if (init.name.trim().length === 0) {
      throw new Error('course name must not be blank');
    }
    if (init.code.trim().length === 0) {
      throw new Error('course code must not be blank');
    }
    this.id = init.id ?? 0;
    this.name = init.name;
    this.code = init.code;
    const rawInstr = init.instructor?.trim() ?? '';
    this.instructor = rawInstr.length > 0 ? rawInstr.slice(0, 120) : null;
    this.targetPercent = init.targetPercent ?? Percent.DEFAULT_TARGET;
    this.colorArgb = init.colorArgb ?? 0;
    this.archived = init.archived ?? false;
    this.semesterId = init.semesterId ?? null;
  }

  get displayLabel(): string {
    return this.code === this.name ? this.name : `${this.code} — ${this.name}`;
  }

  isIn(semester: Semester): boolean {
    return this.semesterId === semester.id;
  }

  copy(overrides: Partial<CourseInit>): Course {
    return new Course({
      id: overrides.id ?? this.id,
      name: overrides.name ?? this.name,
      code: overrides.code ?? this.code,
      instructor: overrides.instructor !== undefined ? overrides.instructor : this.instructor,
      targetPercent: overrides.targetPercent ?? this.targetPercent,
      colorArgb: overrides.colorArgb ?? this.colorArgb,
      archived: overrides.archived ?? this.archived,
      semesterId: overrides.semesterId !== undefined ? overrides.semesterId : this.semesterId,
    });
  }
}
