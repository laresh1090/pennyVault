# backend/test/unit/affiliate-import-rules.test.ts

Copy this file to `project/backend/test/unit/affiliate-import-rules.test.ts`. 166 lines. Generated from the real code: do not edit here.

```ts
import { describe, expect, it } from 'vitest';
import { codeCandidates } from '../../src/services/affiliate-math';
import { checkImport, mapHeader, MAX_ROWS, parseCsv, parseRate, pickCode, type ImportContext } from '../../src/services/affiliate-import-rules';

const reserved = (c: string) => c === 'admin';
const ctx = (over: Partial<ImportContext> = {}): ImportContext => ({
  commissionType: 'PERCENT',
  nested: true,
  uplineBps: 300,
  existing: [
    { id: 'a1', email: 'ada@shop.ng', code: 'ada', status: 'ACTIVE' },
    { id: 'a2', email: 'gone@shop.ng', code: 'gone', status: 'REMOVED' },
  ],
  reserved,
  ...over,
});
const csv = (...lines: string[]) => lines.join('\n');

describe('parseCsv', () => {
  it('reads quotes, doubled quotes, CRLF, a BOM and a missing last newline', () => {
    expect(parseCsv('﻿name,note\r\n"Obi, Tunde","said ""hi"""\r\nAda,x')).toEqual([
      ['name', 'note'],
      ['Obi, Tunde', 'said "hi"'],
      ['Ada', 'x'],
    ]);
  });
  it('keeps a newline inside quotes and ends cleanly on a trailing newline', () => {
    expect(parseCsv('a,b\n"one\ntwo",c\n')).toEqual([
      ['a', 'b'],
      ['one\ntwo', 'c'],
    ]);
  });
  it('reads semicolon and tab files (Excel in many countries)', () => {
    expect(parseCsv('name;email\nAda;a@b.co')).toEqual([['name', 'email'], ['Ada', 'a@b.co']]);
    expect(parseCsv('name\temail\nAda\ta@b.co')).toEqual([['name', 'email'], ['Ada', 'a@b.co']]);
  });
  it('keeps a quote that is not at the start of a cell', () => {
    expect(parseCsv('a\n5" screen')).toEqual([['a'], ['5" screen']]);
  });
});

describe('mapHeader', () => {
  it('matches loose names in any order, first one wins', () => {
    expect(mapHeader(['E-mail Address', 'Full Name', 'Referred by', 'Commission %', 'Ref Code', 'Mobile', 'Notes', 'Name'])).toEqual({
      email: 0,
      name: 1,
      upline: 2,
      rate: 3,
      code: 4,
      phone: 5,
      note: 6,
    });
  });
  it('needs name and email', () => {
    expect(mapHeader(['name', 'phone'])).toBeNull();
  });
});

describe('parseRate and pickCode', () => {
  it('reads percentages as bps and amounts as kobo', () => {
    expect(parseRate('7.5%', false)).toBe(750);
    expect(parseRate('₦2,500', true)).toBe(250_000n);
    expect(parseRate('2.555', false)).toBeNull();
    expect(parseRate('ten', false)).toBeNull();
  });
  it('makes a free code from the name, skipping used and reserved ones', () => {
    expect(pickCode('Tunde Obi', new Set(), reserved)).toBe('tunde');
    expect(pickCode('Tunde Obi', new Set(['tunde']), reserved)).not.toBe('tunde');
    const used = new Set(codeCandidates('Tunde Obi', 30));
    expect(pickCode('Tunde Obi', used, () => false)).toBe(`${[...used][0].slice(0, 20)}31`);
    expect(pickCode('Tunde', new Set(['partner31']), () => true)).toBe('partner32');
  });
});

describe('checkImport', () => {
  it('refuses files it cannot use', () => {
    expect(checkImport('', ctx()).fileError).toMatch(/empty/);
    expect(checkImport('foo,bar\n1,2', ctx()).fileError).toMatch(/name.*email/);
    expect(checkImport('name,email\n,\n', ctx()).fileError).toMatch(/only the header/);
    const big = ['name,email', ...Array.from({ length: MAX_ROWS + 1 }, (_, i) => `P ${i},p${i}@x.co`)].join('\n');
    expect(checkImport(big, ctx()).fileError).toMatch(/at most/);
  });

  it('imports good rows uplines first, makes codes, and skips people already in', () => {
    const r = checkImport(
      csv(
        'name,email,upline,rate,code,phone,note',
        'Chi Eze,chi@x.co,bola@x.co,,,,',
        'Bola Ade,BOLA@x.co,ada,4%,,0803,top seller',
        'Ada Again,ada@shop.ng,,,,,',
        'Tunde Obi,tunde@x.co,,,TundeO,,',
      ),
      ctx(),
    );
    expect(r.fileError).toBeNull();
    expect(r.counts).toEqual({ ok: 3, skip: 1, error: 0 });
    expect(r.order).toEqual([3, 2, 5]); // Bola before Chi
    const [chi, bola, ada, tunde] = r.rows;
    expect(chi).toMatchObject({ parent: { line: 3 }, code: 'chi' });
    expect(bola).toMatchObject({ email: 'bola@x.co', parent: { id: 'a1' }, commissionBps: 400, phone: '0803', note: 'top seller', code: 'bola' });
    expect(ada).toMatchObject({ status: 'skip' });
    expect(ada.warnings[0]).toMatch(/already in your program/i);
    expect(tunde.code).toBe('tundeo');
  });

  it('reports what is wrong with each row', () => {
    const r = checkImport(
      csv(
        'name,email,code,rate,phone,note',
        `A,not-an-email,admin,60,${'9'.repeat(31)},${'n'.repeat(1001)}`,
        'Dup One,dup@x.co,ada,0,,',
        'Dup Two,dup@x.co,same,abc,,',
        'Dup Three,three@x.co,same,48,,',
      ),
      ctx(),
    );
    expect(r.counts.error).toBe(4);
    expect(r.rows[0].problems.join(' ')).toMatch(/Name.*Email.*Phone.*Note.*Code "admin".*Rate 60 is too high/);
    expect(r.rows[1].problems.join(' ')).toMatch(/isn't a number above 0.*already used by ada@shop.ng/);
    expect(r.rows[2].problems.join(' ')).toMatch(/same email is on line 3/);
    expect(r.rows[3].problems.join(' ')).toMatch(/too high/);
    expect(r.rows[3].problems.join(' ')).toMatch(/same code is on line 4/);
    expect(r.order).toEqual([]);
  });

  it('checks uplines: unknown, not active, oneself, a loop, and rows under a bad row', () => {
    const r = checkImport(
      csv(
        'name,email,upline',
        'Self Ref,self@x.co,self@x.co',
        'No One,none@x.co,ghost@x.co',
        'Under Gone,under@x.co,gone',
        'Loop A,la@x.co,lb@x.co',
        'Loop B,lb@x.co,la@x.co',
        'Below Loop,bl@x.co,la@x.co',
        'Below Bad,bb@x.co,none@x.co',
      ),
      ctx(),
    );
    const msg = (line: number) => r.rows.find((x) => x.line === line)!.problems.join(' ');
    expect(msg(2)).toMatch(/own upline/);
    expect(msg(3)).toMatch(/isn't in your program/);
    expect(msg(4)).toMatch(/isn't an active partner \(removed\)/);
    expect(msg(5)).toMatch(/loop/);
    expect(msg(6)).toMatch(/loop/);
    expect(msg(7)).toMatch(/upline \(line 5\) can't be imported/);
    expect(msg(8)).toMatch(/upline \(line 3\) can't be imported/);
    expect(r.counts).toEqual({ ok: 0, skip: 0, error: 7 });
  });

  it('a row reached through its recruit before its own turn is still ordered once', () => {
    const r = checkImport(csv('name,email,upline', 'Kid One,k1@x.co,mum@x.co', 'Kid Two,k2@x.co,mum@x.co', 'Mum Ade,mum@x.co,'), ctx());
    expect(r.order).toEqual([4, 2, 3]);
  });

  it('a row shorter than the header just has those cells empty', () => {
    expect(checkImport(csv('name,email,phone,note', 'Ada Obi,new@x.co'), ctx()).rows[0]).toMatchObject({ status: 'ok', phone: null, note: null });
  });

  it('a direct program ignores uplines; a fixed program reads amounts', () => {
    const r = checkImport(csv('name,email,upline,rate', 'Kid One,k1@x.co,ada,2500'), ctx({ nested: false, commissionType: 'FIXED', uplineBps: 0 }));
    expect(r.rows[0]).toMatchObject({ status: 'ok', parent: null, commissionKobo: 250_000n, commissionBps: null });
    expect(r.rows[0].warnings[0]).toMatch(/Upline ignored/);
  });
});
```
