/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

import { MemberDecl, ParseDiagnostic, ParsedFile } from '../model';
import type { HostApi } from '../plugin';
import { splitLines } from '../text/encoding';
import { scanLines, type ScannedLine } from '../text/scanner';
import { controlKeyword, controlLine, type ControlKind } from '../text/blocks';
import { readOnlyReason } from './rename';
import { symbolName } from './diagnostics';

/** Código del diagnóstico (para filtrarlo, configurarlo o suprimirlo). */
export const DEEP_NESTING = 'S134';

/** Niveles de anidamiento permitidos, si la regla no trae otro en `max`. */
export const DEFAULT_MAX_NESTING = 4;

/**
 * Los bloques que cuentan como un nivel: las **condicionales**. No cuentan los bucles ni el `try`
 * —Sonar sí los cuenta en `S134`, pero acá pesa más lo que cuesta leer, que son las ramas—, ni los
 * tramos de un bloque (`else`, `case`, `catch`), que son el mismo bloque y no agregan nivel.
 */
export const NESTING_KINDS: readonly ControlKind[] = ['if', 'docase'];

const ES_CODIGO = (m: MemberDecl): boolean => m.kind === 'method' || m.kind === 'procedure' || m.kind === 'function';

/** Saca de la pila hasta el último bloque de ese tipo, inclusive. Código sin cerrar no desalinea el resto. */
function cerrar(stack: ControlKind[], kind: ControlKind): void {
  for (let i = stack.length - 1; i >= 0; i--) {
    if (stack[i] === kind) {
      stack.length = i;
      return;
    }
  }
}

/** Avisos de un método: uno por cada bloque que abre el primer nivel de más. */
function revisar(
  m: MemberDecl,
  scanned: ScannedLine[],
  lines: string[],
  max: number,
  cuentan: ReadonlySet<ControlKind>,
  out: ParseDiagnostic[],
): void {
  const stack: ControlKind[] = [];
  const hasta = Math.min(m.range.end.line, scanned.length - 1);
  for (let i = m.range.start.line; i <= hasta; i++) {
    const s = scanned[i];
    if (s.isComment || s.isText) continue;
    // Continuación de la línea anterior: no empieza una sentencia nueva.
    if (i > 0 && scanned[i - 1].continues && !scanned[i - 1].isComment && !scanned[i - 1].isText) continue;
    const c = controlLine(s.masked);
    if (!c || c.branch) continue;
    if (c.closes && cuentan.has(c.closes)) cerrar(stack, c.closes);
    if (c.andCloses && cuentan.has(c.andCloses)) cerrar(stack, c.andCloses);
    if (!c.opens || !cuentan.has(c.opens)) continue;
    stack.push(c.opens);
    // Solo el primer nivel de más: lo que está adentro ya quedó avisado por este.
    if (stack.length !== max + 1) continue;
    const palabra = controlKeyword(s.masked);
    const inicio = palabra ? palabra.start : s.masked.length - s.masked.trimStart().length;
    const fin = palabra ? palabra.end : (lines[i] ?? '').trimEnd().length;
    out.push({
      range: { start: { line: i, character: inicio }, end: { line: i, character: fin } },
      code: DEEP_NESTING,
      message: `Anidamiento muy profundo: el ${palabra?.word ?? 'bloque'} de ${symbolName(m)} abre el nivel ${stack.length} y el máximo es ${max}.`,
    });
  }
}

/**
 * **S134**: condicionales anidadas más profundo que el máximo configurado. Cuentan `if` y `do case`;
 * no cuentan sus tramos (`else`, `case`), que son el mismo bloque, ni los bucles, ni el `try`, ni el
 * `with`. Qué cuenta es un parámetro, así que una distribución puede ser más estricta.
 *
 * Se avisa **una vez por cada bloque que abre el primer nivel de más**, no en cada sentencia de
 * adentro: el problema es ese punto, y lo que está debajo se arregla solo al partir el método.
 * Como en `L1`, `L2` y `S138`, los archivos que nadie edita a mano no se miran.
 */
export function deepNestingDiagnostics(
  uri: string,
  text: string,
  parsed: ParsedFile,
  api: HostApi,
  max = DEFAULT_MAX_NESTING,
  kinds: readonly ControlKind[] = NESTING_KINDS,
): ParseDiagnostic[] {
  const out: ParseDiagnostic[] = [];
  if (max <= 0 || readOnlyReason(uri, api)) return out;
  const lines = splitLines(text);
  const scanned = scanLines(lines);
  const cuentan = new Set(kinds);
  const miembros = [...parsed.classes.flatMap((c) => c.members), ...parsed.procedures].filter(ES_CODIGO);
  for (const m of miembros) revisar(m, scanned, lines, max, cuentan, out);
  return out;
}
