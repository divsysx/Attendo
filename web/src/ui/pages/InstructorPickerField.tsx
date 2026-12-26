import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, ChevronRight, Plus, Search, X } from 'lucide-react';
import {
  MAX_INSTRUCTOR_LENGTH,
  filterFacultyOptions,
  isCustomInstructor,
  normalizeManualInstructor,
  type FacultyOption,
} from './facultyPickerHelper';

interface InstructorPickerFieldProps {
  id: string;
  value: string;
  onChange: (next: string) => void;
  facultyOptions: readonly FacultyOption[];
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function InstructorPickerField({
  id,
  value,
  onChange,
  facultyOptions,
}: InstructorPickerFieldProps) {
  const [open, setOpen] = useState(false);
  const [manualMode, setManualMode] = useState(false);
  const [query, setQuery] = useState('');
  const [manualText, setManualText] = useState('');

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const manualInputRef = useRef<HTMLInputElement | null>(null);
  const wasOpenRef = useRef(false);

  const filtered = useMemo(
    () => filterFacultyOptions(facultyOptions, query),
    [facultyOptions, query],
  );

  function openPicker() {
    setQuery('');
    setManualMode(false);
    setManualText(
      isCustomInstructor(value, facultyOptions)
        ? value.trim().slice(0, MAX_INSTRUCTOR_LENGTH)
        : '',
    );
    setOpen(true);
  }

  function closePicker() {
    setOpen(false);
  }

  function switchToManual() {
    if (manualText.trim().length === 0 && query.trim().length > 0) {
      setManualText(query.trim().slice(0, MAX_INSTRUCTOR_LENGTH));
    }
    setManualMode(true);
  }

  function commitManual() {
    const normalized = normalizeManualInstructor(manualText);
    onChange(normalized ?? '');
    setOpen(false);
  }

  // Restore focus to trigger button whenever the modal closes.
  useEffect(() => {
    if (wasOpenRef.current && !open) {
      triggerRef.current?.focus();
    }
    wasOpenRef.current = open;
  }, [open]);

  // Focus the active step's primary input when opening or switching steps.
  useEffect(() => {
    if (!open) return;
    const target = manualMode ? manualInputRef.current : searchInputRef.current;
    target?.focus();
  }, [open, manualMode]);

  // Capture Escape (stopping propagation so parent modals stay open) and trap Tab focus.
  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    }
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open]);

  const hasValue = value.trim().length > 0;

  return (
    <div>
      <label htmlFor={id} className="block text-xs font-medium text-[var(--ink-muted)]">
        Instructor (optional)
      </label>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        onClick={openPicker}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="mt-1 flex min-h-[44px] w-full items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-left text-base hover:bg-[var(--bg-surface-interactive)] sm:text-sm"
      >
        <span
          className={
            hasValue
              ? 'truncate text-[var(--ink-primary)]'
              : 'truncate text-[var(--ink-muted)]'
          }
        >
          {hasValue ? value : 'Use timetable (optional)'}
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
      </button>

      {open && (
        <div
          className="fixed inset-0 z-[60] flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) closePicker();
          }}
        >
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label={manualMode ? 'Add instructor manually' : 'Choose instructor'}
            className="w-full max-w-md rounded-t-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 shadow-xl sm:rounded-xl"
          >
            {!manualMode ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-base font-semibold text-[var(--ink-primary)]">
                    Choose instructor
                  </h2>
                  <div className="flex items-center gap-1">
                    {hasValue && (
                      <button
                        type="button"
                        onClick={() => {
                          onChange('');
                          closePicker();
                        }}
                        className="min-h-[36px] rounded-md px-2.5 text-xs font-medium text-[var(--ink-muted)] hover:bg-[var(--bg-surface-interactive)] hover:text-[var(--ink-primary)]"
                      >
                        Clear instructor
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label="Close instructor picker"
                      onClick={closePicker}
                      className="inline-flex h-9 w-9 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--bg-surface-interactive)]"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <div className="relative">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-muted)]"
                    aria-hidden="true"
                  />
                  <input
                    ref={searchInputRef}
                    type="search"
                    aria-label="Search faculty"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search by name or code (e.g. DRB)"
                    className="min-h-[44px] w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] py-2 pl-9 pr-3 text-base text-[var(--ink-primary)] sm:text-sm"
                  />
                </div>

                {filtered.length === 0 ? (
                  <div className="space-y-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4">
                    <p className="text-sm text-[var(--ink-muted)]">
                      {facultyOptions.length === 0
                        ? 'No faculty directory loaded for this semester.'
                        : 'No matching instructor in the directory.'}
                    </p>
                    <button
                      type="button"
                      onClick={switchToManual}
                      className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--accent-primary)] px-4 text-sm font-semibold text-[var(--accent-on-primary)]"
                    >
                      <Plus className="h-4 w-4" aria-hidden="true" />
                      Not in the list? Add manually
                    </button>
                  </div>
                ) : (
                  <>
                    <ul
                      role="listbox"
                      aria-label="Faculty directory"
                      className="max-h-72 divide-y divide-[var(--border-hairline)] overflow-y-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)]"
                    >
                      {filtered.map((opt) => {
                        const selected =
                          value.trim().toLowerCase() === opt.name.toLowerCase();
                        return (
                          <li key={`${opt.code}:${opt.name}`} role="option" aria-selected={selected}>
                            <button
                              type="button"
                              onClick={() => {
                                onChange(opt.name);
                                closePicker();
                              }}
                              className="flex min-h-[48px] w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left hover:bg-[var(--bg-surface-interactive)]"
                            >
                              <span className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--ink-primary)]">
                                {opt.name}
                              </span>
                              <span className="flex shrink-0 items-center gap-2">
                                {opt.code && (
                                  <span className="rounded bg-[var(--bg-surface-subtle)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-muted)]">
                                    {opt.code}
                                  </span>
                                )}
                                {selected && (
                                  <Check
                                    className="h-4 w-4 text-[var(--accent-primary)]"
                                    aria-label="Selected"
                                  />
                                )}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>

                    <button
                      type="button"
                      onClick={switchToManual}
                      className="flex min-h-[48px] w-full items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 text-left text-sm font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]"
                    >
                      <Plus className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
                      Not in the list? Add manually
                    </button>
                  </>
                )}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setManualMode(false)}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg px-2 text-sm font-medium text-[var(--ink-muted)] hover:bg-[var(--bg-surface-interactive)] hover:text-[var(--ink-primary)]"
                  >
                    <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                    Back to list
                  </button>
                  <button
                    type="button"
                    aria-label="Close instructor picker"
                    onClick={closePicker}
                    className="inline-flex h-9 w-9 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--bg-surface-interactive)]"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>

                <div>
                  <h2 className="text-base font-semibold text-[var(--ink-primary)]">
                    Add instructor manually
                  </h2>
                  <label
                    htmlFor={`${id}-manual`}
                    className="mt-3 block text-xs font-medium text-[var(--ink-muted)]"
                  >
                    Instructor name
                  </label>
                  <input
                    ref={manualInputRef}
                    id={`${id}-manual`}
                    type="text"
                    maxLength={MAX_INSTRUCTOR_LENGTH}
                    value={manualText}
                    onChange={(e) => setManualText(e.target.value.slice(0, MAX_INSTRUCTOR_LENGTH))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        commitManual();
                      }
                    }}
                    placeholder="e.g. Prof. R. Sharma"
                    className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-base text-[var(--ink-primary)] sm:text-sm"
                  />
                  <div className="mt-1.5 flex items-center justify-between text-xs text-[var(--ink-muted)]">
                    <span>Leave blank to use timetable.</span>
                    <span className="tabular-nums">
                      {manualText.length} / {MAX_INSTRUCTOR_LENGTH}
                    </span>
                  </div>
                </div>

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setManualMode(false)}
                    className="min-h-[44px] rounded-lg border border-[var(--border-hairline)] px-4 text-sm text-[var(--ink-primary)]"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={commitManual}
                    className="min-h-[44px] rounded-lg bg-[var(--accent-primary)] px-4 text-sm font-semibold text-[var(--accent-on-primary)]"
                  >
                    Save
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
