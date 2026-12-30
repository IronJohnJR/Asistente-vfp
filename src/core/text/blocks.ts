/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

/**
 * Bloques de control del lenguaje, reconocidos por el principio de la línea. Lo usan el plegado
 * (E2.4) y la regla de anidamiento (`S134`, P3.9): las dos necesitan saber qué abre y qué cierra
 * cada línea, y una sola definición evita que se vayan separando.
 *
 * Siempre se mira `masked` —el código sin el contenido de los strings, vacío en los comentarios y
 * dentro de `TEXT…ENDTEXT`—, así que un `endif` escrito en un string o en un comentario no cierra
 * nada.
 */

/** Los bloques que anidan control de flujo. `case` es un tramo del `do case`, no un bloque aparte. */
export type ControlKind = 'if' | 'docase' | 'case' | 'loop' | 'try';

/** Qué le hace una línea al anidamiento. */
export interface ControlLine {
  /** El bloque que cierra. */
  closes?: ControlKind;
  /** Un segundo bloque que cierra: `endcase` cierra el tramo `case` y además el `do case`. */
  andCloses?: ControlKind;
  /** El bloque que abre. */
  opens?: ControlKind;
  /**
   * La línea no abre un bloque nuevo sino otro tramo del mismo (`else`, `case`, `catch`): cierra uno
   * y abre otro, y el nivel de anidamiento no cambia.
   */
  branch?: boolean;
}

const IF_RE = /^\s*if\b/i;
const ELSE_RE = /^\s*else\b/i;
const IF_END_RE = /^\s*endif\b/i;
const DOCASE_RE = /^\s*do\s+case\b/i;
const CASE_RE = /^\s*(?:case\b|otherwise\b)/i;
const CASE_END_RE = /^\s*endcase\b/i;
const FOR_RE = /^\s*for\b/i;
const FOR_END_RE = /^\s*(?:endfor\b|next\b)/i;
const SCAN_RE = /^\s*scan\b/i;
const SCAN_END_RE = /^\s*endscan\b/i;
const DO_WHILE_RE = /^\s*do\s+while\b/i;
const DO_END_RE = /^\s*enddo\b/i;
const TRY_RE = /^\s*try\b/i;
const CATCH_RE = /^\s*(?:catch\b|finally\b)/i;
const TRY_END_RE = /^\s*endtry\b/i;

/** Qué abre y qué cierra esta línea de código, o undefined si no toca el anidamiento. */
export function controlLine(masked: string): ControlLine | undefined {
  if (IF_END_RE.test(masked)) return { closes: 'if' };
  if (ELSE_RE.test(masked)) return { closes: 'if', opens: 'if', branch: true };
  if (IF_RE.test(masked)) return { opens: 'if' };
  if (CASE_END_RE.test(masked)) return { closes: 'case', andCloses: 'docase' };
  if (DOCASE_RE.test(masked)) return { opens: 'docase' };
  if (CASE_RE.test(masked)) return { closes: 'case', opens: 'case', branch: true };
  if (TRY_END_RE.test(masked)) return { closes: 'try' };
  if (CATCH_RE.test(masked)) return { closes: 'try', opens: 'try', branch: true };
  if (TRY_RE.test(masked)) return { opens: 'try' };
  if (FOR_END_RE.test(masked) || SCAN_END_RE.test(masked) || DO_END_RE.test(masked)) return { closes: 'loop' };
  if (FOR_RE.test(masked) || SCAN_RE.test(masked) || DO_WHILE_RE.test(masked)) return { opens: 'loop' };
  return undefined;
}

/** La palabra con la que arranca la línea (`if`, `do case`, `scan`…), para nombrarla en un aviso. */
export function controlKeyword(masked: string): { word: string; start: number; end: number } | undefined {
  const m = /^\s*(do\s+case|do\s+while|[A-Za-z#]+)/.exec(masked);
  if (!m) return undefined;
  const start = m[0].length - m[1].length;
  return { word: m[1].replace(/\s+/g, ' ').toLowerCase(), start, end: start + m[1].length };
}
