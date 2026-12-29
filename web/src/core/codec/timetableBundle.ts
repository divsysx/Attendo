import { Glossary, TimetableCsv, type TimetableCutover } from '../engine';
import {
  type IsoDate,
  type IsoInstant,
  RoomBooking,
  Semester,
  SemesterType,
  type SemesterTypeName,
  type SessionKindName,
  TimeGrid,
  parseIsoDate,
  parseIsoInstantMs,
} from '../model';
import { CanonicalJson, type RawJsonValue, parseRawJson } from './canonicalJson';

export class TermHint {
  readonly year: number;
  readonly type: SemesterTypeName;
  readonly startDate: IsoDate;
  readonly endDate: IsoDate;

  constructor(year: number, type: SemesterTypeName, startDate: IsoDate, endDate: IsoDate) {
    this.year = year;
    this.type = type;
    this.startDate = startDate;
    this.endDate = endDate;
    this.toSemester();
  }

  toSemester(): Semester {
    return new Semester({
      year: this.year,
      type: this.type,
      startDate: this.startDate,
      endDate: this.endDate,
    });
  }
}

export interface TimetableBundle {
  readonly sequence: number;
  readonly revision: string;
  readonly publishedAt: IsoInstant;
  readonly termHint: TermHint | null;
  readonly stemExceptions: ReadonlySet<string>;
  readonly recurringSaturdaySections: ReadonlySet<string>;
  readonly saturdayEffectiveFrom?: ReadonlyMap<string, IsoDate>;
  /** Local evidence from successive verified grids. Never part of the signed payload. */
  readonly saturdayTransitions?: ReadonlyMap<string, IsoDate>;
  readonly migrations: readonly TimetableCutover[];
  readonly subjects: Glossary;
  readonly faculty: Glossary;
  readonly bookings: readonly RoomBooking[];
}

export type TimetableBundleResult =
  | { readonly valid: true; readonly bundle: TimetableBundle }
  | { readonly valid: false; readonly reason: string };

const PINNED_PUBLIC_KEY_SPKI =
  'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE713UsVkRLDDab6VHFx5P/Pca4XDm41jDALt4WPhIy+LVPjzmvtyinCkdur5gTJR6BvzyPJSniy5EelURRouQjg==';

const PAYLOAD_ALLOWED_KEYS = new Set([
  'sequence',
  'revision',
  'publishedAt',
  'termHint',
  'stemExceptions',
  'recurringSaturdaySections',
  'saturdayEffectiveFrom',
  'migrations',
  'subjects',
  'faculty',
  'bookings',
]);
const TERM_HINT_ALLOWED_KEYS = new Set(['year', 'type', 'startDate', 'endDate']);
const CUTOVER_ALLOWED_KEYS = new Set(['sequence', 'effectiveFrom', 'renames', 'introduced']);
const BOOKING_ALLOWED_KEYS = new Set([
  'day',
  'startHour',
  'units',
  'room',
  'subject',
  'section',
  'faculty',
  'kind',
  'batch',
]);

function base64ToBytes(b64: string): Uint8Array | null {
  const cleaned = b64.trim();
  if (cleaned.length === 0) return null;
  try {
    const binary = globalThis.atob(cleaned);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Converts an ASN.1 DER ECDSA P-256 signature to a 64-byte IEEE P1363 signature (`r || s`)
 * for WebCrypto `crypto.subtle.verify`.
 */
function derToP1363(der: Uint8Array): Uint8Array | null {
  if (der.length < 8 || der[0] !== 0x30) return null;
  let offset = 1;
  let seqLen = der[offset++]!;
  if ((seqLen & 0x80) !== 0) {
    const lenBytes = seqLen & 0x7f;
    if (lenBytes === 0 || lenBytes > 2 || offset + lenBytes > der.length) return null;
    seqLen = 0;
    for (let i = 0; i < lenBytes; i++) {
      seqLen = (seqLen << 8) | der[offset++]!;
    }
  }
  if (offset + seqLen !== der.length) return null;

  function readInt(): Uint8Array | null {
    if (offset + 2 > der.length || der[offset++] !== 0x02) return null;
    const len = der[offset++]!;
    if (len === 0 || offset + len > der.length) return null;
    const slice = der.subarray(offset, offset + len);
    offset += len;
    let start = 0;
    while (start < slice.length - 1 && slice[start] === 0x00) start++;
    const trimmed = slice.subarray(start);
    if (trimmed.length > 32) return null;
    const out = new Uint8Array(32);
    out.set(trimmed, 32 - trimmed.length);
    return out;
  }

  const r = readInt();
  const s = readInt();
  if (!r || !s || offset !== der.length) return null;

  const p1363 = new Uint8Array(64);
  p1363.set(r, 0);
  p1363.set(s, 32);
  return p1363;
}

async function verifySignature(
  message: Uint8Array,
  signatureBase64: string,
  publicKeySpkiBase64: string,
): Promise<boolean> {
  try {
    const spkiBytes = base64ToBytes(publicKeySpkiBase64);
    const sigBytes = base64ToBytes(signatureBase64);
    if (!spkiBytes || !sigBytes) return false;

    const p1363 = sigBytes.length === 64 && sigBytes[0] !== 0x30 ? sigBytes : derToP1363(sigBytes);
    if (!p1363) return false;

    const key = await globalThis.crypto.subtle.importKey(
      'spki',
      spkiBytes as BufferSource,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    return await globalThis.crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      p1363 as BufferSource,
      message as BufferSource,
    );
  } catch {
    return false;
  }
}

function checkUnknownKeys(
  entries: ReadonlyMap<string, RawJsonValue>,
  allowed: ReadonlySet<string>,
  label: string,
): string | null {
  for (const key of entries.keys()) {
    if (!allowed.has(key)) return `Unknown key '${key}' in ${label}`;
  }
  return null;
}

function parseBundleKind(raw: string | null): SessionKindName | null {
  const norm = (raw ?? '').trim().toUpperCase();
  switch (norm) {
    case '':
    case 'L':
    case 'LECTURE':
      return 'LECTURE';
    case 'P':
    case 'PRACTICAL':
    case 'LAB':
      return 'PRACTICAL';
    case 'T':
    case 'TUTORIAL':
      return 'TUTORIAL';
    default:
      return null;
  }
}

export const TimetableBundleCodec = {
  FORMAT: 'attendo-timetable',
  SCHEMA_VERSION: 1,
  SIGNATURE_ALGORITHM: 'ecdsa-p256-sha256',
  PINNED_PUBLIC_KEY_SPKI,

  async decodeAndVerify(
    rawJson: string,
    publicKeySpkiBase64: string = PINNED_PUBLIC_KEY_SPKI,
    minSequence = 1,
  ): Promise<TimetableBundleResult> {
    let root: RawJsonValue;
    try {
      root = parseRawJson(rawJson);
    } catch {
      return { valid: false, reason: 'Bundle is not a JSON object' };
    }
    if (root.kind !== 'object') {
      return { valid: false, reason: 'Bundle is not a JSON object' };
    }

    const formatNode = root.entries.get('format');
    const format = formatNode?.kind === 'string' ? formatNode.value : null;
    if (format !== TimetableBundleCodec.FORMAT) {
      return { valid: false, reason: `Unsupported bundle format: ${String(format)}` };
    }

    const schemaNode = root.entries.get('schemaVersion');
    const schemaVersion =
      schemaNode?.kind === 'number' && Number.isInteger(schemaNode.value)
        ? schemaNode.value
        : null;
    if (schemaVersion !== TimetableBundleCodec.SCHEMA_VERSION) {
      return {
        valid: false,
        reason: `Unsupported bundle schemaVersion: ${String(schemaVersion)}`,
      };
    }

    const sigObj = root.entries.get('signature');
    if (!sigObj || sigObj.kind !== 'object') {
      return { valid: false, reason: 'Missing signature object' };
    }
    const algNode = sigObj.entries.get('algorithm');
    const algorithm = algNode?.kind === 'string' ? algNode.value : null;
    if (
      algorithm === null ||
      algorithm.toLowerCase() !== TimetableBundleCodec.SIGNATURE_ALGORITHM
    ) {
      return { valid: false, reason: `Unsupported signature algorithm: ${String(algorithm)}` };
    }
    const sigValNode = sigObj.entries.get('value');
    const signatureValue =
      sigValNode?.kind === 'string' && sigValNode.value.trim().length > 0
        ? sigValNode.value
        : null;
    if (signatureValue === null) {
      return { valid: false, reason: 'Missing signature value' };
    }

    const payloadNode = root.entries.get('payload');
    if (!payloadNode || payloadNode.kind !== 'object') {
      return { valid: false, reason: 'Missing payload object' };
    }

    const canonicalBytes = new TextEncoder().encode(CanonicalJson.stringify(payloadNode));
    const verified = await verifySignature(canonicalBytes, signatureValue, publicKeySpkiBase64);
    if (!verified) {
      return { valid: false, reason: 'Invalid bundle signature' };
    }

    const unknownPayloadKey = checkUnknownKeys(
      payloadNode.entries,
      PAYLOAD_ALLOWED_KEYS,
      'payload',
    );
    if (unknownPayloadKey !== null) {
      return { valid: false, reason: `Malformed bundle payload: ${unknownPayloadKey}` };
    }

    const seqNode = payloadNode.entries.get('sequence');
    if (!seqNode || seqNode.kind !== 'number' || !Number.isInteger(seqNode.value)) {
      return { valid: false, reason: 'Malformed bundle payload: missing integer sequence' };
    }
    const sequence = seqNode.value;
    if (sequence < 1) return { valid: false, reason: 'sequence must be >= 1' };
    if (sequence < minSequence) {
      return {
        valid: false,
        reason: `sequence ${sequence} is older than minimum required ${minSequence}`,
      };
    }

    const revNode = payloadNode.entries.get('revision');
    if (!revNode || revNode.kind !== 'string') {
      return { valid: false, reason: 'Malformed bundle payload: missing revision' };
    }
    const revision = revNode.value.trim();
    if (revision.length === 0) return { valid: false, reason: 'revision must not be blank' };

    const pubNode = payloadNode.entries.get('publishedAt');
    if (!pubNode || pubNode.kind !== 'string' || parseIsoInstantMs(pubNode.value) === null) {
      return { valid: false, reason: `Invalid publishedAt: ${pubNode?.kind === 'string' ? pubNode.value : 'missing'}` };
    }
    const publishedAt = pubNode.value;

    // termHint
    let termHint: TermHint | null = null;
    const hintNode = payloadNode.entries.get('termHint');
    if (hintNode !== undefined && hintNode.kind !== 'null') {
      if (hintNode.kind !== 'object') {
        return { valid: false, reason: 'Malformed bundle payload: termHint must be an object' };
      }
      const unk = checkUnknownKeys(hintNode.entries, TERM_HINT_ALLOWED_KEYS, 'termHint');
      if (unk !== null) return { valid: false, reason: unk };
      const yearN = hintNode.entries.get('year');
      const typeN = hintNode.entries.get('type');
      const startN = hintNode.entries.get('startDate');
      const endN = hintNode.entries.get('endDate');
      if (
        !yearN ||
        yearN.kind !== 'number' ||
        !Number.isInteger(yearN.value) ||
        !typeN ||
        typeN.kind !== 'string' ||
        !startN ||
        startN.kind !== 'string' ||
        !endN ||
        endN.kind !== 'string'
      ) {
        return { valid: false, reason: 'Malformed bundle payload: invalid termHint fields' };
      }
      const typeUpper = typeN.value.trim().toUpperCase();
      const matchedType = SemesterType.entries.find((t) => t === typeUpper);
      if (!matchedType) {
        return { valid: false, reason: `Invalid termHint.type: ${typeN.value}` };
      }
      const startDate = parseIsoDate(startN.value);
      if (startDate === null) {
        return { valid: false, reason: `Invalid termHint.startDate: ${startN.value}` };
      }
      const endDate = parseIsoDate(endN.value);
      if (endDate === null) {
        return { valid: false, reason: `Invalid termHint.endDate: ${endN.value}` };
      }
      try {
        termHint = new TermHint(yearN.value, matchedType, startDate, endDate);
      } catch (err) {
        return {
          valid: false,
          reason: `Invalid termHint: ${err instanceof Error ? err.message : 'invalid'}`,
        };
      }
    }

    // stemExceptions
    const stemExceptions = new Set<string>();
    const stemNode = payloadNode.entries.get('stemExceptions');
    if (stemNode !== undefined) {
      if (stemNode.kind !== 'array') {
        return { valid: false, reason: 'stemExceptions must be an array' };
      }
      for (const item of stemNode.items) {
        if (item.kind !== 'string') {
          return { valid: false, reason: 'stemExceptions must contain strings' };
        }
        const norm = item.value.trim().toUpperCase();
        if (norm.length === 0) {
          return { valid: false, reason: 'stemExceptions contains a blank entry' };
        }
        stemExceptions.add(norm);
      }
    }

    // recurringSaturdaySections
    const recurringSaturdaySections = new Set<string>();
    const satNode = payloadNode.entries.get('recurringSaturdaySections');
    if (satNode !== undefined) {
      if (satNode.kind !== 'array') {
        return { valid: false, reason: 'recurringSaturdaySections must be an array' };
      }
      for (const item of satNode.items) {
        if (item.kind !== 'string') {
          return { valid: false, reason: 'recurringSaturdaySections must contain strings' };
        }
        const norm = item.value.trim();
        if (norm.length === 0) {
          return { valid: false, reason: 'recurringSaturdaySections contains a blank entry' };
        }
        recurringSaturdaySections.add(norm);
      }
    }

    const saturdayEffectiveFrom = new Map<string, IsoDate>();
    const starts = payloadNode.entries.get('saturdayEffectiveFrom');
    if (starts) {
      if (starts.kind !== 'object') return { valid: false, reason: 'saturdayEffectiveFrom must be an object' };
      for (const [section, value] of starts.entries) {
        const date = value.kind === 'string' && parseIsoDate(value.value);
        if (!section || section.trim() !== section || !date) {
          return { valid: false, reason: 'Invalid saturdayEffectiveFrom section or date' };
        }
        saturdayEffectiveFrom.set(section, date);
      }
    }
    // migrations
    const migrations: TimetableCutover[] = [];
    const migNode = payloadNode.entries.get('migrations');
    if (migNode !== undefined) {
      if (migNode.kind !== 'array') {
        return { valid: false, reason: 'migrations must be an array' };
      }
      let lastSeq = 0;
      for (let i = 0; i < migNode.items.length; i++) {
        const item = migNode.items[i]!;
        if (item.kind !== 'object') {
          return { valid: false, reason: `migrations[${i}] must be an object` };
        }
        const unk = checkUnknownKeys(item.entries, CUTOVER_ALLOWED_KEYS, `migrations[${i}]`);
        if (unk !== null) return { valid: false, reason: unk };

        const cSeqN = item.entries.get('sequence');
        if (!cSeqN || cSeqN.kind !== 'number' || !Number.isInteger(cSeqN.value)) {
          return { valid: false, reason: `migrations[${i}].sequence missing` };
        }
        if (cSeqN.value < 1 || cSeqN.value > sequence) {
          return {
            valid: false,
            reason: `migrations[${i}].sequence (${cSeqN.value}) out of range 1..${sequence}`,
          };
        }
        if (cSeqN.value <= lastSeq) {
          return { valid: false, reason: 'migrations must have strictly increasing sequences' };
        }
        lastSeq = cSeqN.value;

        const effN = item.entries.get('effectiveFrom');
        const effDate = effN?.kind === 'string' ? parseIsoDate(effN.value) : null;
        if (effDate === null) {
          return { valid: false, reason: `migrations[${i}].effectiveFrom invalid` };
        }

        const renames: Record<string, string> = {};
        const renN = item.entries.get('renames');
        if (renN !== undefined) {
          if (renN.kind !== 'object') {
            return { valid: false, reason: `migrations[${i}].renames must be an object` };
          }
          for (const [k, v] of renN.entries) {
            if (v.kind !== 'string') {
              return { valid: false, reason: `migrations[${i}].renames must map to strings` };
            }
            const f = k.trim().toUpperCase();
            const t = v.value.trim().toUpperCase();
            if (f.length === 0 || t.length === 0) {
              return {
                valid: false,
                reason: `migrations[${i}].renames has blank key or value`,
              };
            }
            renames[f] = t;
          }
        }

        const introduced = new Set<string>();
        const introN = item.entries.get('introduced');
        if (introN !== undefined) {
          if (introN.kind !== 'array') {
            return { valid: false, reason: `migrations[${i}].introduced must be an array` };
          }
          for (const entry of introN.items) {
            if (entry.kind !== 'string') {
              return { valid: false, reason: `migrations[${i}].introduced must contain strings` };
            }
            const norm = entry.value.trim().toUpperCase();
            if (norm.length === 0) {
              return { valid: false, reason: `migrations[${i}].introduced has blank entry` };
            }
            introduced.add(norm);
          }
        }

        migrations.push({
          sequence: cSeqN.value,
          effectiveFrom: effDate,
          renames,
          introduced,
        });
      }
    }

    // bookings
    const bookingsNode = payloadNode.entries.get('bookings');
    if (!bookingsNode || bookingsNode.kind !== 'array' || bookingsNode.items.length === 0) {
      return { valid: false, reason: 'bookings must not be empty' };
    }
    const bookings: RoomBooking[] = [];
    for (let i = 0; i < bookingsNode.items.length; i++) {
      const item = bookingsNode.items[i]!;
      if (item.kind !== 'object') {
        return { valid: false, reason: `bookings[${i}] must be an object` };
      }
      const unk = checkUnknownKeys(item.entries, BOOKING_ALLOWED_KEYS, `bookings[${i}]`);
      if (unk !== null) return { valid: false, reason: unk };

      const dayN = item.entries.get('day');
      const startN = item.entries.get('startHour');
      const unitsN = item.entries.get('units');
      const subjectN = item.entries.get('subject');
      const sectionN = item.entries.get('section');
      if (
        !dayN ||
        dayN.kind !== 'string' ||
        !startN ||
        startN.kind !== 'number' ||
        !Number.isInteger(startN.value) ||
        !unitsN ||
        unitsN.kind !== 'number' ||
        !Number.isInteger(unitsN.value) ||
        !subjectN ||
        subjectN.kind !== 'string' ||
        !sectionN ||
        sectionN.kind !== 'string'
      ) {
        return { valid: false, reason: `bookings[${i}] missing required fields` };
      }

      const day = TimetableCsv.parseDay(dayN.value);
      if (day === null) {
        return { valid: false, reason: `bookings[${i}].day invalid: ${dayN.value}` };
      }
      if (!TimeGrid.fits(startN.value, unitsN.value)) {
        return {
          valid: false,
          reason: `bookings[${i}] (${startN.value} +${unitsN.value}h) does not fit TimeGrid`,
        };
      }
      const subject = subjectN.value.trim();
      const section = sectionN.value.trim();
      if (subject.length === 0 || section.length === 0) {
        return { valid: false, reason: `bookings[${i}] missing subject or section` };
      }

      const roomN = item.entries.get('room');
      const facultyN = item.entries.get('faculty');
      const batchN = item.entries.get('batch');
      const kindN = item.entries.get('kind');

      const room =
        roomN && roomN.kind === 'string' && roomN.value.trim().length > 0
          ? roomN.value.trim()
          : null;
      const faculty =
        facultyN && facultyN.kind === 'string' && facultyN.value.trim().length > 0
          ? facultyN.value.trim()
          : null;
      const batch =
        batchN && batchN.kind === 'string' && batchN.value.trim().length > 0
          ? batchN.value.trim()
          : null;
      const kindRaw =
        kindN === undefined || kindN.kind === 'null'
          ? 'L'
          : kindN.kind === 'string'
            ? kindN.value
            : null;
      if (kindRaw === null) {
        return { valid: false, reason: `bookings[${i}].kind must be a string` };
      }
      const kind = parseBundleKind(kindRaw);
      if (kind === null) {
        return { valid: false, reason: `bookings[${i}].kind invalid: ${kindRaw}` };
      }

      bookings.push(
        new RoomBooking({
          dayOfWeek: day,
          startHour: startN.value,
          units: unitsN.value,
          room,
          subject,
          section,
          faculty,
          kind,
          batch,
        }),
      );
    }

    // subjects & faculty glossaries
    const subjectsMap = new Map<string, string>();
    const subjectsNode = payloadNode.entries.get('subjects');
    if (subjectsNode !== undefined) {
      if (subjectsNode.kind !== 'object') {
        return { valid: false, reason: 'subjects must be an object' };
      }
      for (const [k, v] of subjectsNode.entries) {
        if (v.kind !== 'string') return { valid: false, reason: 'subjects values must be strings' };
        const c = k.trim().toUpperCase();
        const n = v.value.trim();
        if (c.length === 0 || n.length === 0) {
          return { valid: false, reason: 'subjects contains a blank code or name' };
        }
        subjectsMap.set(c, n);
      }
    }

    const facultyMap = new Map<string, string>();
    const facultyNode = payloadNode.entries.get('faculty');
    if (facultyNode !== undefined) {
      if (facultyNode.kind !== 'object') {
        return { valid: false, reason: 'faculty must be an object' };
      }
      for (const [k, v] of facultyNode.entries) {
        if (v.kind !== 'string') return { valid: false, reason: 'faculty values must be strings' };
        const c = k.trim().toUpperCase();
        const n = v.value.trim();
        if (c.length === 0 || n.length === 0) {
          return { valid: false, reason: 'faculty contains a blank code or name' };
        }
        facultyMap.set(c, n);
      }
    }

    return {
      valid: true,
      bundle: {
        sequence,
        revision,
        publishedAt,
        termHint,
        stemExceptions,
        recurringSaturdaySections,
        saturdayEffectiveFrom,
        migrations,
        subjects: new Glossary(subjectsMap),
        faculty: new Glossary(facultyMap),
        bookings: TimetableCsv.mergeAdjacent(bookings),
      },
    };
  },
} as const;
