/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

/**
 * Selection Range (E2.4): Shift+Alt+→ expande la selección por estructura.
 *
 * Escalera, de adentro hacia afuera: palabra → cadena `a.b.c` o grupo entre paréntesis → sentencia
 * (la línea lógica, con sus continuaciones `;`) → cada bloque que la contiene → método → clase →
 * archivo. Los bloques salen del mismo recorrido que el plegado, así que las dos funciones ven lo
 * mismo.
 */

import { FoldingRange, SelectionRange } from 'vscode-languageserver-types';
import type { Pos, Rng } from '../model';
import { logicalLineAt, toOffset, toPosition, type LogicalLine } from '../text/logicalLines';
import { wordAt, type CursorContext } from './resolve';

/** Cierres de bloque: el plegado termina una línea antes, y la selección los incluye. */
const BLOCK_CLOSE_RE =
  /^\s*(?:enddefine|endfunc|endproc|endif|else|endcase|case|otherwise|endfor|next|enddo|endscan|endwith|catch|finally|endtry|endtext|#\s*endif)\b/i;

const CHAIN_CHAR_RE = /[\w.]/;

function rng(startLine: number, startCharacter: number, endLine: number, endCharacter: number): Rng {
  return { start: { line: startLine, character: startCharacter }, end: { line: endLine, character: endCharacter } };
}

function contains(outer: Rng, inner: Rng): boolean {
  if (outer.start.line > inner.start.line || outer.end.line < inner.end.line) return false;
  if (outer.start.line === inner.start.line && outer.start.character > inner.start.character) return false;
  if (outer.end.line === inner.end.line && outer.end.character < inner.end.character) return false;
  return true;
}

function same(a: Rng, b: Rng): boolean {
  return (
    a.start.line === b.start.line &&
    a.start.character === b.start.character &&
    a.end.line === b.end.line &&
    a.end.character === b.end.character
  );
}

/** Cadena `a.b.c` alrededor del offset, en coordenadas lógicas. */
function chainAt(masked: string, offset: number): { start: number; end: number } | undefined {
  let s = Math.min(offset, masked.length);
  let e = s;
  while (s > 0 && CHAIN_CHAR_RE.test(masked[s - 1])) s--;
  while (e < masked.length && CHAIN_CHAR_RE.test(masked[e])) e++;
  while (s < e && masked[s] === '.') s++;
  while (e > s && masked[e - 1] === '.') e--;
  return e > s ? { start: s, end: e } : undefined;
}

/** Grupo entre paréntesis más cercano que contiene al offset (incluye los paréntesis). */
function groupAt(masked: string, offset: number): { start: number; end: number } | undefined {
  let depth = 0;
  let open = -1;
  for (let i = Math.min(offset, masked.length) - 1; i >= 0; i--) {
    const ch = masked[i];
    if (ch === ')') depth++;
    else if (ch === '(') {
      if (depth === 0) {
        open = i;
        break;
      }
      depth--;
    }
  }
  if (open < 0) return undefined;
  depth = 0;
  for (let i = open + 1; i < masked.length; i++) {
    const ch = masked[i];
    if (ch === '(') depth++;
    else if (ch === ')') {
      if (depth === 0) return { start: open, end: i + 1 };
      depth--;
    }
  }
  return { start: open, end: masked.length };
}

function logicalRange(ll: LogicalLine, start: number, end: number): Rng {
  const a = toPosition(ll, start);
  const b = toPosition(ll, end);
  return { start: a, end: b };
}

/** La sentencia entera: de la primera columna con contenido al final de la última línea física. */
function statementRange(ll: LogicalLine, lines: string[]): Rng {
  const first = lines[ll.startLine] ?? '';
  const last = lines[ll.endLine] ?? '';
  return rng(ll.startLine, first.length - first.trimStart().length, ll.endLine, last.length);
}

/** Bloques que contienen la línea, de adentro hacia afuera, con su línea de cierre incluida. */
function enclosingBlocks(blocks: FoldingRange[], lines: string[], line: number): Rng[] {
  const found: Rng[] = [];
  for (const b of blocks) {
    const cierre = BLOCK_CLOSE_RE.test(lines[b.endLine + 1] ?? '') ? b.endLine + 1 : b.endLine;
    if (line < b.startLine || line > cierre) continue;
    const texto = lines[b.startLine] ?? '';
    found.push(rng(b.startLine, texto.length - texto.trimStart().length, cierre, (lines[cierre] ?? '').length));
  }
  return found.sort((a, b) => b.start.line - a.start.line || a.end.line - b.end.line);
}

/** Encadena los rangos del más chico al más grande, descartando repetidos y los que no contienen. */
function chainRanges(ranges: Rng[]): SelectionRange | undefined {
  const utiles: Rng[] = [];
  for (const r of ranges) {
    const previo = utiles[utiles.length - 1];
    if (previo && (same(previo, r) || !contains(r, previo))) continue;
    utiles.push(r);
  }
  let actual: SelectionRange | undefined;
  for (let i = utiles.length - 1; i >= 0; i--) actual = { range: utiles[i], parent: actual };
  return actual;
}

/** Cadena de selección para cada posición pedida. */
export function selectionRanges(base: CursorContext, positions: Pos[], blocks: FoldingRange[]): SelectionRange[] {
  const lines = base.lines;
  const ultima = Math.max(lines.length - 1, 0);
  const archivo = rng(0, 0, ultima, (lines[ultima] ?? '').length);
  const out: SelectionRange[] = [];
  for (const position of positions) {
    const ranges: Rng[] = [];
    const lineText = lines[position.line] ?? '';
    const w = wordAt(lineText, Math.min(position.character, lineText.length));
    if (w) ranges.push(rng(position.line, w.start, position.line, w.end));
    const ll = logicalLineAt(base.scanned, position.line);
    const offset = ll ? toOffset(ll, position.line, position.character) : -1;
    if (ll && offset >= 0) {
      const cadena = chainAt(ll.masked, offset);
      if (cadena) ranges.push(logicalRange(ll, cadena.start, cadena.end));
      const grupo = groupAt(ll.masked, offset);
      if (grupo) ranges.push(logicalRange(ll, grupo.start, grupo.end));
      ranges.push(statementRange(ll, lines));
    } else {
      ranges.push(rng(position.line, lineText.length - lineText.trimStart().length, position.line, lineText.length));
    }
    ranges.push(...enclosingBlocks(blocks, lines, position.line));
    // El método y la clase salen del parseo, que es más preciso que el recorrido de bloques.
    const member = miembroEn(base, position.line);
    if (member) ranges.push(member.range);
    const cls = base.parsed.classes.find((c) => c.range.start.line <= position.line && position.line <= c.range.end.line);
    if (cls) ranges.push(cls.range);
    ranges.push(archivo);
    out.push(chainRanges(ranges) ?? { range: archivo });
  }
  return out;
}

/** Método o procedimiento que contiene la línea (para posiciones que no son código). */
function miembroEn(ctx: CursorContext, line: number): { range: Rng } | undefined {
  const cls = ctx.parsed.classes.find((c) => c.range.start.line <= line && line <= c.range.end.line);
  const pool = cls ? cls.members : ctx.parsed.procedures;
  return pool.find((m) => m.kind !== 'property' && m.kind !== 'object' && m.range.start.line <= line && line <= m.range.end.line);
}
