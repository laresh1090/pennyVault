# backend/src/lib/pdf.ts

Copy this file to `project/backend/src/lib/pdf.ts`. 138 lines. Generated from the real code: do not edit here.

```ts
/*
 * A very small PDF writer for receipts and statements: text in Helvetica (regular and bold),
 * lines and filled boxes, on A4 pages. No dependency, no fonts to ship: Helvetica is one of the
 * 14 fonts every PDF reader has.
 *
 * Those built-in fonts only have Western European letters (WinAnsi). Text is converted: the
 * naira sign becomes "NGN ", curly quotes and dashes become plain ones, anything else unknown
 * becomes "?". So write money with pdfMoney(), not the ₦ formatter.
 *
 * Coordinates are points (1/72 inch) from the TOP-left corner, which is easier to lay out than
 * PDF's own bottom-left origin.
 */

export const A4 = { width: 595, height: 842 } as const;

export type Rgb = readonly [number, number, number];

export type PdfOp =
  | { kind: 'text'; x: number; y: number; text: string; size?: number; bold?: boolean; color?: Rgb; align?: 'left' | 'right' | 'center' }
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number; width?: number; color?: Rgb }
  | { kind: 'rect'; x: number; y: number; w: number; h: number; fill: Rgb };

// Helvetica widths (units of 1/1000 of the font size) for characters 32-126, from the font's AFM.
// Bold is a little wider; the regular widths are close enough to line up numbers on the right.
const WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

const REPLACE: Record<string, string> = {
  '₦': 'NGN ',
  '‘': "'",
  '’': "'",
  '“': '"',
  '”': '"',
  '–': '-',
  '—': '-',
  '•': '*',
  '…': '...',
  ' ': ' ',
};

/** Text the built-in fonts can show (WinAnsi / Latin-1 subset). */
export function pdfText(s: string): string {
  let out = '';
  for (const ch of s) {
    const r = REPLACE[ch];
    if (r !== undefined) out += r;
    else out += ch.charCodeAt(0) <= 0xff ? ch : '?'; // (an emoji's first half is above 0xff too)
  }
  return out;
}

/** Width of a line of text in points. */
export function textWidth(s: string, size: number): number {
  let w = 0;
  for (const ch of pdfText(s)) {
    const c = ch.charCodeAt(0);
    w += c >= 32 && c <= 126 ? WIDTHS[c - 32] : 556;
  }
  return (w * size) / 1000;
}

/** Wrap text into lines no wider than `width` points. */
export function wrapText(s: string, size: number, width: number): string[] {
  const out: string[] = [];
  for (const para of s.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (line && textWidth(next, size) > width) {
        out.push(line);
        line = word;
      } else line = next;
    }
    out.push(line);
  }
  return out;
}

const esc = (s: string) => pdfText(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
const num = (n: number) => (Math.round(n * 100) / 100).toString();
const rgb = (c: Rgb) => c.map((v) => num(v / 255)).join(' ');

function content(ops: readonly PdfOp[]): string {
  const out: string[] = [];
  for (const op of ops) {
    if (op.kind === 'rect') {
      out.push(`${rgb(op.fill)} rg ${num(op.x)} ${num(A4.height - op.y - op.h)} ${num(op.w)} ${num(op.h)} re f`);
    } else if (op.kind === 'line') {
      out.push(`${rgb(op.color ?? [220, 226, 228])} RG ${num(op.width ?? 0.8)} w ${num(op.x1)} ${num(A4.height - op.y1)} m ${num(op.x2)} ${num(A4.height - op.y2)} l S`);
    } else {
      const size = op.size ?? 10;
      const w = textWidth(op.text, size);
      const x = op.align === 'right' ? op.x - w : op.align === 'center' ? op.x - w / 2 : op.x;
      out.push(`BT /${op.bold ? 'F2' : 'F1'} ${num(size)} Tf ${rgb(op.color ?? [26, 38, 41])} rg ${num(x)} ${num(A4.height - op.y)} Td (${esc(op.text)}) Tj ET`);
    }
  }
  return out.join('\n');
}

/** Build the PDF file. Each item of `pages` is one page's drawing operations. */
export function renderPdf(pages: readonly (readonly PdfOp[])[], info: { title: string; author?: string } = { title: 'Document' }): Buffer {
  const objects: string[] = [];
  const add = (body: string) => objects.push(body); // the new length = the object number (they start at 1)

  const catalog = add(''); // filled in below
  const pagesObj = add('');
  const regular = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const bold = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const infoObj = add(`<< /Title (${esc(info.title)}) /Producer (PennyVault)${info.author ? ` /Author (${esc(info.author)})` : ''} >>`);

  const kids: number[] = [];
  for (const ops of pages.length ? pages : [[]]) {
    const stream = content(ops);
    const streamObj = add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
    kids.push(
      add(
        `<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${A4.width} ${A4.height}] /Resources << /Font << /F1 ${regular} 0 R /F2 ${bold} 0 R >> >> /Contents ${streamObj} 0 R >>`,
      ),
    );
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objects[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;

  let body = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(body, 'latin1'));
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body, 'latin1');
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${infoObj} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}
```
