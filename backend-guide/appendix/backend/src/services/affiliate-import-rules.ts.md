# backend/src/services/affiliate-import-rules.ts

Copy this file to `project/backend/src/services/affiliate-import-rules.ts`. 278 lines. Generated from the real code: do not edit here.

```ts
import { CODE_RE, codeCandidates, MAX_TOTAL_BPS, normalizeCode } from './affiliate-math';

/*
 * Importing a store's existing partners from a CSV (E1). Pure: no database. The service
 * (affiliate-import.ts) loads who is already in the program, runs checkImport, shows the preview,
 * and on "Import" creates the rows in `order` (an upline is always created before its recruits).
 *
 * Columns (header names are matched loosely, any order, extra columns ignored):
 *   name, email          required
 *   code                 the link code (?ref=<code>); made from the name when empty
 *   phone, note
 *   upline               email or code of their recruiter: someone already in the program, or a
 *                        row of the same file (nested programs only)
 *   rate                 their own commission: a percentage ("7.5" or "7.5%") or, for a
 *                        fixed-amount program, an amount ("2500")
 */

export const MAX_ROWS = 2_000;

export interface ImportContext {
  commissionType: 'PERCENT' | 'FIXED' | 'PER_INSTALLMENT';
  nested: boolean;
  /** PERCENT nested programs: the upline levels' rates added up (an own rate must leave room for them) */
  uplineBps: number;
  /** people already in the program, by lowercase email and by code */
  existing: { id: string; email: string; code: string; status: string }[];
  reserved: (code: string) => boolean;
}

export interface RowResult {
  line: number; // line in the file (the header is line 1)
  name: string;
  email: string;
  code: string | null; // asked for, or made from the name (always set once checkImport is done, for rows that are ok)
  phone: string | null;
  note: string | null;
  upline: string | null; // as written in the file
  /** what the upline resolved to: an existing person's id, or another row's line */
  parent: { id: string } | { line: number } | null;
  commissionBps: number | null;
  commissionKobo: bigint | null;
  status: 'ok' | 'skip' | 'error';
  problems: string[];
  warnings: string[];
}

export interface ImportCheck {
  rows: RowResult[];
  /** lines of the ok rows, uplines first */
  order: number[];
  counts: { ok: number; skip: number; error: number };
  /** a problem with the whole file (nothing can be imported) */
  fileError: string | null;
}

// ---------------------------------------------------------------- CSV

/** Split CSV text into rows of cells: quotes, "" inside quotes, CRLF, a BOM, and ; or tab files. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const first = src.split(/\r?\n/, 1)[0];
  const count = (ch: string) => first.split(ch).length - 1;
  const sep = count('\t') > count(',') && count('\t') >= count(';') ? '\t' : count(';') > count(',') ? ';' : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

type Field = 'name' | 'email' | 'code' | 'phone' | 'upline' | 'rate' | 'note';

const ALIASES: Record<Field, string[]> = {
  name: ['name', 'fullname', 'partner', 'affiliate', 'partnername', 'affiliatename'],
  email: ['email', 'emailaddress', 'mail'],
  code: ['code', 'ref', 'refcode', 'referralcode', 'linkcode', 'affiliatecode'],
  phone: ['phone', 'phonenumber', 'mobile', 'whatsapp'],
  upline: ['upline', 'recruiter', 'recruitedby', 'referredby', 'parent', 'sponsor'],
  rate: ['rate', 'commission', 'commissionrate', 'ownrate'],
  note: ['note', 'notes', 'comment'],
};

const squash = (h: string) => h.toLowerCase().replace(/[^a-z]/g, '');

/** Which column holds which field; null when name or email can't be found. */
export function mapHeader(header: string[]): Partial<Record<Field, number>> | null {
  const map: Partial<Record<Field, number>> = {};
  header.forEach((h, i) => {
    const key = squash(h);
    const field = (Object.keys(ALIASES) as Field[]).find((f) => ALIASES[f].includes(key));
    if (field && map[field] === undefined) map[field] = i;
  });
  return map.name === undefined || map.email === undefined ? null : map;
}

// ---------------------------------------------------------------- rows

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** "7.5", "7.5%" → 750 bps; "2,500" / "₦2,500" → 250000 kobo. null when it isn't a number. */
export function parseRate(raw: string, fixed: boolean): number | bigint | null {
  const s = raw.replace(/[,\s₦%]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  const hundredths = BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0'));
  return fixed ? hundredths : Number(hundredths);
}

/** A free code made from the name, not in `used` and not reserved. */
export function pickCode(name: string, used: Set<string>, reserved: (c: string) => boolean): string {
  const tries = codeCandidates(name, 30).filter((c) => !reserved(c));
  const free = tries.find((c) => !used.has(c));
  if (free) return free;
  const base = (tries[0] ?? 'partner').slice(0, 20);
  let n = 31;
  while (used.has(`${base}${n}`)) n++;
  return `${base}${n}`;
}

export function checkImport(text: string, ctx: ImportContext): ImportCheck {
  const empty = (fileError: string): ImportCheck => ({ rows: [], order: [], counts: { ok: 0, skip: 0, error: 0 }, fileError });
  const all = parseCsv(text);
  const header = all[0];
  if (!header || header.every((h) => !h.trim())) return empty('The file is empty.');
  const cols = mapHeader(header);
  if (!cols) return empty('The first line must name the columns, with at least "name" and "email".');
  const body = all.map((cells, i) => ({ cells, line: i + 1 })).slice(1).filter((r) => r.cells.some((c) => c.trim()));
  if (!body.length) return empty('The file has no people in it, only the header line.');
  if (body.length > MAX_ROWS) return empty(`Import at most ${MAX_ROWS.toLocaleString('en')} people at a time. Split the file.`);

  const fixed = ctx.commissionType === 'FIXED';
  const byEmail = new Map(ctx.existing.map((e) => [e.email.toLowerCase(), e]));
  const byCode = new Map(ctx.existing.map((e) => [e.code, e]));
  const cell = (cells: string[], f: Field) => (cols[f] === undefined ? '' : (cells[cols[f]!] ?? '').trim());

  // 1. each row on its own
  const rows: RowResult[] = body.map(({ cells, line }) => {
    const r: RowResult = {
      line,
      name: cell(cells, 'name'),
      email: cell(cells, 'email').toLowerCase(),
      code: cell(cells, 'code') ? normalizeCode(cell(cells, 'code')) : null,
      phone: cell(cells, 'phone') || null,
      note: cell(cells, 'note') || null,
      upline: cell(cells, 'upline') || null,
      parent: null,
      commissionBps: null,
      commissionKobo: null,
      status: 'ok',
      problems: [],
      warnings: [],
    };
    if (r.name.length < 2 || r.name.length > 100) r.problems.push('Name must be 2 to 100 characters.');
    if (!EMAIL_RE.test(r.email) || r.email.length > 254) r.problems.push('Email is missing or not valid.');
    if (r.phone && r.phone.length > 30) r.problems.push('Phone is too long.');
    if (r.note && r.note.length > 1_000) r.problems.push('Note is too long (1,000 characters at most).');
    if (r.code && (!CODE_RE.test(r.code) || ctx.reserved(r.code))) r.problems.push(`Code "${r.code}" can't be used: 3 to 30 letters, numbers, - or _, and not a reserved word.`);

    const rate = cell(cells, 'rate');
    if (rate) {
      const v = parseRate(rate, fixed);
      if (v === null || v === 0 || v === 0n) r.problems.push(`Rate "${rate}" isn't a number above 0.`);
      else if (fixed) r.commissionKobo = v as bigint;
      else if ((v as number) + ctx.uplineBps > MAX_TOTAL_BPS) r.problems.push(`Rate ${rate} is too high: with the upline levels it goes over ${MAX_TOTAL_BPS / 100}%.`);
      else r.commissionBps = v as number;
    }

    const there = byEmail.get(r.email);
    if (there && !r.problems.length) {
      r.status = 'skip';
      r.warnings.push(`Already in your program (${there.status.toLowerCase()}); left as it is.`);
    }
    return r;
  });

  // 2. the same email or code twice in the file, or a code someone already has
  const seenEmail = new Map<string, number>();
  const seenCode = new Map<string, number>();
  for (const r of rows) {
    if (r.status === 'skip') continue;
    const e = seenEmail.get(r.email);
    if (e) r.problems.push(`The same email is on line ${e}.`);
    else seenEmail.set(r.email, r.line);
    if (!r.code) continue;
    const c = seenCode.get(r.code);
    if (c) r.problems.push(`The same code is on line ${c}.`);
    else if (byCode.has(r.code)) r.problems.push(`Code "${r.code}" is already used by ${byCode.get(r.code)!.email}.`);
    else seenCode.set(r.code, r.line);
  }

  // 3. uplines: someone already in the program, or another row of this file
  const fileRow = (ref: string) => rows.find((x) => x.status !== 'skip' && (x.email === ref || x.code === ref));
  for (const r of rows) {
    if (!r.upline || r.status === 'skip') continue;
    if (!ctx.nested) {
      r.warnings.push('Upline ignored: your program pays only the seller (direct).');
      continue;
    }
    const ref = r.upline.toLowerCase();
    const existing = byEmail.get(ref) ?? byCode.get(normalizeCode(ref));
    const inFile = fileRow(ref);
    if (inFile === r) r.problems.push("A person can't be their own upline.");
    else if (inFile) r.parent = { line: inFile.line };
    else if (existing && ['ACTIVE', 'PAUSED'].includes(existing.status)) r.parent = { id: existing.id };
    else if (existing) r.problems.push(`Upline ${r.upline} isn't an active partner (${existing.status.toLowerCase()}).`);
    else r.problems.push(`Upline ${r.upline} isn't in your program or in this file.`);
  }

  // 4. order uplines first; rows in a loop, or under a row with a problem, can't be imported
  for (const r of rows) if (r.problems.length) r.status = 'error';
  const lineOf = new Map(rows.map((r) => [r.line, r]));
  const order: number[] = [];
  const state = new Map<number, 'visiting' | 'done' | 'bad'>();
  /** 'ok' once the row and its uplines can be created; { loop } while unwinding a loop that started at that line */
  const visit = (r: RowResult): 'ok' | 'bad' | { loop: number } => {
    const s = state.get(r.line);
    if (s === 'done') return 'ok';
    if (s === 'bad') return 'bad';
    if (s === 'visiting') return { loop: r.line };
    if (r.status !== 'ok') {
      state.set(r.line, 'bad');
      return 'bad';
    }
    state.set(r.line, 'visiting');
    const up = r.parent && 'line' in r.parent ? lineOf.get(r.parent.line)! : null;
    const res = up ? visit(up) : 'ok';
    if (res === 'ok') {
      state.set(r.line, 'done');
      order.push(r.line);
      return 'ok';
    }
    r.status = 'error';
    r.problems.push(res === 'bad' ? `Its upline (line ${up!.line}) can't be imported.` : 'Its uplines go round in a loop back to this person.');
    state.set(r.line, 'bad');
    // past the person the loop started at, the rows below are simply under a row that can't be imported
    return res !== 'bad' && res.loop !== r.line ? res : 'bad';
  };
  for (const r of rows) visit(r);

  // 5. codes for the rest, made from the name
  const used = new Set([...byCode.keys(), ...rows.flatMap((r) => (r.code ? [r.code] : []))]);
  for (const line of order) {
    const r = lineOf.get(line)!;
    if (r.code) continue;
    r.code = pickCode(r.name, used, ctx.reserved);
    used.add(r.code);
  }

  const counts = { ok: 0, skip: 0, error: 0 };
  for (const r of rows) counts[r.status]++;
  return { rows, order, counts, fileError: null };
}
```
