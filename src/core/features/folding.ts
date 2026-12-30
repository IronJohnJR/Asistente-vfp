/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

/**
 * Plegado por estructura del lenguaje (E2.4).
 *
 * Un solo recorrido de las líneas escaneadas. Se mira `masked`, que es el código sin el contenido de
 * los strings y queda vacío en los comentarios y dentro de `TEXT…ENDTEXT`: un `endif` escrito en un
 * string, en un comentario o dentro de un bloque de texto no cierra nada.
 *
 * El rango termina en la línea **anterior** al cierre, para que el `endif` o el `endfunc` queden a la
 * vista cuando el bloque está plegado.
 */

import { FoldingRange, FoldingRangeKind } from 'vscode-languageserver-types';
import type { ScannedLine } from '../text/scanner';
import { controlLine, type ControlKind } from '../text/blocks';
import type { CursorContext } from './resolve';

type BlockKind = ControlKind | 'class' | 'method' | 'with' | 'text' | 'preproc';

/** Apertura pendiente de cierre. */
interface Open {
  kind: BlockKind;
  line: number;
}

const CLASS_RE = /^\s*define\s+class\b/i;
const CLASS_END_RE = /^\s*enddefine\b/i;
const METHOD_RE = /^\s*(?:(?:protected|hidden)\s+)?(?:function|procedure)\s+[\w.]+/i;
const METHOD_END_RE = /^\s*(?:endfunc|endproc)\b/i;
const WITH_RE = /^\s*with\b/i;
const WITH_END_RE = /^\s*endwith\b/i;
const TEXT_RE = /^\s*text\b(?!\s*=)/i;
const TEXT_END_RE = /^\s*endtext\b/i;
const PREPROC_RE = /^\s*#\s*if(?:def|ndef)?\b/i;
const PREPROC_END_RE = /^\s*#\s*endif\b/i;

/** Un rango vale la pena si esconde al menos una línea. */
function push(out: FoldingRange[], startLine: number, endLine: number, kind?: FoldingRangeKind): void {
  if (endLine > startLine) out.push(kind ? { startLine, endLine, kind } : { startLine, endLine });
}

/** Última línea con contenido hasta `to` (para los bloques sin cierre explícito). */
function lastNonBlank(scanned: ScannedLine[], to: number): number {
  let i = Math.min(to, scanned.length - 1);
  while (i > 0 && scanned[i].text.trim() === '') i--;
  return i;
}

/**
 * Cierra las aperturas pendientes hasta la primera de tipo `kind` (incluida) y la devuelve.
 * Lo que quedó abierto por encima se cierra en el mismo punto: el código VFP real tiene bloques sin
 * cerrar, y conviene plegar de más antes que perder el método entero.
 */
function closeUntil(stack: Open[], kind: BlockKind, line: number, out: FoldingRange[]): Open | undefined {
  for (let i = stack.length - 1; i >= 0; i--) {
    if (stack[i].kind !== kind) continue;
    for (let j = stack.length - 1; j > i; j--) push(out, stack[j].line, line - 1);
    const open = stack[i];
    stack.length = i;
    return open;
  }
  return undefined;
}

/** Cierra `kind` y pliega hasta la línea anterior al cierre. */
function closeBlock(stack: Open[], kind: BlockKind, line: number, out: FoldingRange[]): Open | undefined {
  const open = closeUntil(stack, kind, line, out);
  if (open) push(out, open.line, line - 1);
  return open;
}

/** Un método sin `endfunc` termina antes de la declaración (o el `enddefine`) que lo sigue. */
function closeOpenMethod(stack: Open[], scanned: ScannedLine[], line: number, out: FoldingRange[]): void {
  if (!stack.some((o) => o.kind === 'method')) return;
  const fin = lastNonBlank(scanned, line - 1);
  const open = closeUntil(stack, 'method', line, out);
  if (open) push(out, open.line, fin);
}

/** Rangos de plegado del archivo. */
export function foldingRanges(ctx: CursorContext): FoldingRange[] {
  const scanned = ctx.scanned;
  const out: FoldingRange[] = [];
  const stack: Open[] = [];
  for (let i = 0; i < scanned.length; i++) {
    const s = scanned[i];
    if (s.isComment || s.isText) continue;
    // Continuación de la línea anterior: no empieza una sentencia nueva.
    if (i > 0 && scanned[i - 1].continues && !scanned[i - 1].isComment && !scanned[i - 1].isText) continue;
    const m = s.masked;
    if (TEXT_END_RE.test(m)) closeBlock(stack, 'text', i, out);
    else if (TEXT_RE.test(m)) stack.push({ kind: 'text', line: i });
    else if (PREPROC_END_RE.test(m)) closeBlock(stack, 'preproc', i, out);
    else if (PREPROC_RE.test(m)) stack.push({ kind: 'preproc', line: i });
    else if (CLASS_END_RE.test(m)) {
      closeOpenMethod(stack, scanned, i, out);
      closeBlock(stack, 'class', i, out);
    } else if (CLASS_RE.test(m)) stack.push({ kind: 'class', line: i });
    else if (METHOD_END_RE.test(m)) closeBlock(stack, 'method', i, out);
    else if (METHOD_RE.test(m)) {
      // VFP no exige `endfunc`: una declaración nueva cierra la anterior.
      closeOpenMethod(stack, scanned, i, out);
      stack.push({ kind: 'method', line: i });
    } else if (WITH_END_RE.test(m)) closeBlock(stack, 'with', i, out);
    else if (WITH_RE.test(m)) stack.push({ kind: 'with', line: i });
    else {
      // Los bloques de control los reconoce `text/blocks`, que comparte con la regla de anidamiento.
      // Un tramo nuevo (`else`, `case`, `catch`) cierra el anterior y abre el siguiente.
      const c = controlLine(m);
      if (!c) continue;
      if (c.closes) closeBlock(stack, c.closes, i, out);
      if (c.andCloses) closeBlock(stack, c.andCloses, i, out);
      if (c.opens) stack.push({ kind: c.opens, line: i });
    }
  }
  // Lo que quedó abierto al terminar el archivo llega hasta la última línea con contenido.
  const fin = lastNonBlank(scanned, scanned.length - 1);
  for (const open of stack) push(out, open.line, fin);
  out.push(...commentRanges(scanned));
  return out.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
}

/**
 * Grupos de comentarios consecutivos, incluido el bloque `NOTE` con sus continuaciones `;`:
 * el scanner ya marca como comentario las líneas que continúan a un `NOTE`.
 */
function commentRanges(scanned: ScannedLine[]): FoldingRange[] {
  const out: FoldingRange[] = [];
  let start = -1;
  for (let i = 0; i <= scanned.length; i++) {
    const esComentario = i < scanned.length && scanned[i].isComment;
    if (esComentario) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      push(out, start, i - 1, FoldingRangeKind.Comment);
      start = -1;
    }
  }
  return out;
}
