export type RawJsonValue =
  | { readonly kind: 'null' }
  | { readonly kind: 'boolean'; readonly value: boolean }
  | { readonly kind: 'number'; readonly raw: string; readonly value: number }
  | { readonly kind: 'string'; readonly value: string }
  | { readonly kind: 'array'; readonly items: readonly RawJsonValue[] }
  | { readonly kind: 'object'; readonly entries: ReadonlyMap<string, RawJsonValue> };

class JsonParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JsonParseError';
  }
}

class RawJsonParser {
  private readonly src: string;
  private pos = 0;

  constructor(src: string) {
    this.src = src;
  }

  parse(): RawJsonValue {
    this.skipWhitespace();
    const val = this.parseValue();
    this.skipWhitespace();
    if (this.pos !== this.src.length) {
      throw new JsonParseError(`Unexpected trailing character at offset ${this.pos}`);
    }
    return val;
  }

  private skipWhitespace(): void {
    while (this.pos < this.src.length) {
      const ch = this.src.charCodeAt(this.pos);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        this.pos++;
      } else {
        break;
      }
    }
  }

  private parseValue(): RawJsonValue {
    if (this.pos >= this.src.length) {
      throw new JsonParseError(`Unexpected end of JSON input at offset ${this.pos}`);
    }
    const ch = this.src[this.pos]!;
    if (ch === '{') return this.parseObject();
    if (ch === '[') return this.parseArray();
    if (ch === '"') return { kind: 'string', value: this.parseString() };
    if (ch === 't') return this.parseLiteral('true', { kind: 'boolean', value: true });
    if (ch === 'f') return this.parseLiteral('false', { kind: 'boolean', value: false });
    if (ch === 'n') return this.parseLiteral('null', { kind: 'null' });
    if (ch === '-' || (ch >= '0' && ch <= '9')) return this.parseNumber();
    throw new JsonParseError(`Unexpected token '${ch}' at offset ${this.pos}`);
  }

  private parseLiteral<T extends RawJsonValue>(lit: string, value: T): T {
    if (!this.src.startsWith(lit, this.pos)) {
      throw new JsonParseError(`Expected '${lit}' at offset ${this.pos}`);
    }
    this.pos += lit.length;
    return value;
  }

  private parseObject(): RawJsonValue {
    this.pos++; // '{'
    this.skipWhitespace();
    const entries = new Map<string, RawJsonValue>();
    if (this.src[this.pos] === '}') {
      this.pos++;
      return { kind: 'object', entries };
    }
    while (true) {
      this.skipWhitespace();
      if (this.src[this.pos] !== '"') {
        throw new JsonParseError(`Expected string key at offset ${this.pos}`);
      }
      const key = this.parseString();
      this.skipWhitespace();
      if (this.src[this.pos] !== ':') {
        throw new JsonParseError(`Expected ':' at offset ${this.pos}`);
      }
      this.pos++;
      this.skipWhitespace();
      const val = this.parseValue();
      entries.set(key, val);
      this.skipWhitespace();
      const next = this.src[this.pos];
      if (next === '}') {
        this.pos++;
        return { kind: 'object', entries };
      }
      if (next !== ',') {
        throw new JsonParseError(`Expected ',' or '}' at offset ${this.pos}`);
      }
      this.pos++;
    }
  }

  private parseArray(): RawJsonValue {
    this.pos++; // '['
    this.skipWhitespace();
    const items: RawJsonValue[] = [];
    if (this.src[this.pos] === ']') {
      this.pos++;
      return { kind: 'array', items };
    }
    while (true) {
      this.skipWhitespace();
      items.push(this.parseValue());
      this.skipWhitespace();
      const next = this.src[this.pos];
      if (next === ']') {
        this.pos++;
        return { kind: 'array', items };
      }
      if (next !== ',') {
        throw new JsonParseError(`Expected ',' or ']' at offset ${this.pos}`);
      }
      this.pos++;
    }
  }

  private parseString(): string {
    const start = this.pos;
    this.pos++; // opening '"'
    while (this.pos < this.src.length) {
      const code = this.src.charCodeAt(this.pos);
      if (code === 0x22) {
        // closing '"'
        this.pos++;
        const slice = this.src.slice(start, this.pos);
        try {
          return JSON.parse(slice) as string;
        } catch (err) {
          throw new JsonParseError(
            err instanceof Error ? err.message : `Invalid string at offset ${start}`,
          );
        }
      }
      if (code === 0x5c) {
        // backslash escape
        this.pos += 2;
        continue;
      }
      if (code < 0x20) {
        throw new JsonParseError(`Unescaped control character at offset ${this.pos}`);
      }
      this.pos++;
    }
    throw new JsonParseError(`Unterminated string starting at offset ${start}`);
  }

  private parseNumber(): RawJsonValue {
    const start = this.pos;
    if (this.src[this.pos] === '-') this.pos++;
    if (this.pos >= this.src.length) {
      throw new JsonParseError(`Invalid number at offset ${start}`);
    }
    if (this.src[this.pos] === '0') {
      this.pos++;
    } else if (this.src[this.pos]! >= '1' && this.src[this.pos]! <= '9') {
      while (this.pos < this.src.length && this.src[this.pos]! >= '0' && this.src[this.pos]! <= '9') {
        this.pos++;
      }
    } else {
      throw new JsonParseError(`Invalid number at offset ${start}`);
    }

    if (this.src[this.pos] === '.') {
      this.pos++;
      const fracStart = this.pos;
      while (this.pos < this.src.length && this.src[this.pos]! >= '0' && this.src[this.pos]! <= '9') {
        this.pos++;
      }
      if (this.pos === fracStart) {
        throw new JsonParseError(`Invalid fraction in number at offset ${start}`);
      }
    }

    if (this.src[this.pos] === 'e' || this.src[this.pos] === 'E') {
      this.pos++;
      if (this.src[this.pos] === '+' || this.src[this.pos] === '-') this.pos++;
      const expStart = this.pos;
      while (this.pos < this.src.length && this.src[this.pos]! >= '0' && this.src[this.pos]! <= '9') {
        this.pos++;
      }
      if (this.pos === expStart) {
        throw new JsonParseError(`Invalid exponent in number at offset ${start}`);
      }
    }

    const raw = this.src.slice(start, this.pos);
    return { kind: 'number', raw, value: Number(raw) };
  }
}

export function parseRawJson(text: string): RawJsonValue {
  return new RawJsonParser(text).parse();
}

export function rawJsonToJs(node: RawJsonValue): unknown {
  switch (node.kind) {
    case 'null':
      return null;
    case 'boolean':
      return node.value;
    case 'number':
      return node.value;
    case 'string':
      return node.value;
    case 'array':
      return node.items.map(rawJsonToJs);
    case 'object': {
      const obj: Record<string, unknown> = {};
      for (const [k, v] of node.entries) {
        obj[k] = rawJsonToJs(v);
      }
      return obj;
    }
  }
}

export function jsToRawJson(value: unknown): RawJsonValue {
  if (value === null || value === undefined) return { kind: 'null' };
  if (typeof value === 'boolean') return { kind: 'boolean', value };
  if (typeof value === 'number') return { kind: 'number', raw: String(value), value };
  if (typeof value === 'string') return { kind: 'string', value };
  if (Array.isArray(value)) {
    return { kind: 'array', items: value.map(jsToRawJson) };
  }
  if (typeof value === 'object') {
    const entries = new Map<string, RawJsonValue>();
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) entries.set(k, jsToRawJson(v));
    }
    return { kind: 'object', entries };
  }
  throw new Error(`Unsupported JSON value type: ${typeof value}`);
}

function compareUtf16(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function writeCanonical(node: RawJsonValue): string {
  switch (node.kind) {
    case 'null':
      return 'null';
    case 'boolean':
      return node.value ? 'true' : 'false';
    case 'number':
      return node.raw;
    case 'string':
      return JSON.stringify(node.value);
    case 'array':
      return `[${node.items.map(writeCanonical).join(',')}]`;
    case 'object': {
      const keys = Array.from(node.entries.keys()).sort(compareUtf16);
      const pairs = keys.map((k) => `${JSON.stringify(k)}:${writeCanonical(node.entries.get(k)!)}`);
      return `{${pairs.join(',')}}`;
    }
  }
}

export const CanonicalJson = {
  parse: parseRawJson,

  stringify(node: RawJsonValue): string {
    return writeCanonical(node);
  },

  stringifyValue(value: unknown): string {
    return writeCanonical(jsToRawJson(value));
  },

  canonicalizeText(rawJson: string): string {
    return writeCanonical(parseRawJson(rawJson));
  },
} as const;
