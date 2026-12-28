/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

import { MemberDecl, ParseDiagnostic, ParsedFile } from '../model';
import type { HostApi } from '../plugin';
import { splitLines } from '../text/encoding';
import { scanLines, type ScannedLine } from '../text/scanner';
import { readOnlyReason } from './rename';
import { symbolName } from './diagnostics';

/** Código del diagnóstico (para filtrarlo, configurarlo o suprimirlo). */
export const LONG_METHOD = 'S138';

/** Máximo de líneas de código por método, si la regla no trae otro en `max`. */
export const DEFAULT_MAX_METHOD_LINES = 100;

/**
 * Líneas de **código** de un método: de su declaración a su cierre, sin líneas en blanco, sin
 * comentarios y sin lo que hay dentro de un `TEXT…ENDTEXT`. Es lo que cuenta `S138` de Sonar, y es lo
 * que corresponde: un método no es largo por estar documentado.
 */
export function codeLines(scanned: ScannedLine[], m: MemberDecl): number {
  let n = 0;
  const hasta = Math.min(m.range.end.line, scanned.length - 1);
  for (let i = m.range.start.line; i <= hasta; i++) {
    const s = scanned[i];
    if (!s.isComment && !s.isText && s.code.trim()) n++;
  }
  return n;
}

const ES_CODIGO = (m: MemberDecl): boolean => m.kind === 'method' || m.kind === 'procedure' || m.kind === 'function';

/**
 * **S138**: un método con más líneas de código que el máximo configurado. No dice que esté mal, dice
 * que no entra en una pantalla y que probablemente haga varias cosas; el umbral es de la regla
 * (`"S138": { "max": 150 }`), porque lo razonable depende del equipo y del código que ya existe.
 *
 * No se miran los archivos que nadie edita a mano —un generado largo no es deuda de nadie—, ni las
 * propiedades. El aviso va sobre el nombre del método, no sobre el cuerpo entero: subrayar 300 líneas
 * no ayuda a nadie.
 */
export function longMethodDiagnostics(
  uri: string,
  text: string,
  parsed: ParsedFile,
  api: HostApi,
  max = DEFAULT_MAX_METHOD_LINES,
): ParseDiagnostic[] {
  const out: ParseDiagnostic[] = [];
  if (max <= 0 || readOnlyReason(uri, api)) return out;
  const scanned = scanLines(splitLines(text));
  const miembros = [...parsed.classes.flatMap((c) => c.members), ...parsed.procedures].filter(ES_CODIGO);
  for (const m of miembros) {
    const n = codeLines(scanned, m);
    if (n <= max) continue;
    out.push({
      range: m.nameRange,
      code: LONG_METHOD,
      message: `Método muy largo: ${symbolName(m)} tiene ${n} líneas de código y el máximo es ${max}.`,
    });
  }
  return out;
}
