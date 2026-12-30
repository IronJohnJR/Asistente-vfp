/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

/**
 * **N7**: un uso de algo marcado `[Obsoleto]` en su `NOTE` (P3.4).
 *
 * `N0` marca la **declaración**; esta marca cada **llamada y cada acceso**, que es donde hay que
 * cambiar algo. Va como `hint` con el tag `Deprecated`, así que VS Code lo muestra tachado en lugar de
 * sumar una entrada al panel de problemas: son muchos y no son errores.
 *
 * Solo se marca lo que se resuelve **con certeza**. Un receptor de tipo desconocido no se marca,
 * igual que no se colorea: tachar por heurística sería afirmar algo que no se sabe.
 */

import { DiagnosticTag } from 'vscode-languageserver-types';
import type { ParseDiagnostic } from '../model';
import type { CursorContext, Resolver } from './resolve';
import { contextWalker } from './context';
import { symbolName } from './diagnostics';

/** Código del diagnóstico. */
export const DEPRECATED_USE = 'N7';

const IDENT_RE = /[A-Za-z_]\w*/g;

/**
 * Los usos obsoletos del archivo. El filtro barato va primero: el índice dice, con un lookup, si un
 * nombre puede ser obsoleto, y solo entonces se paga la resolución (~75 µs). En un repo sin nada
 * marcado el costo es un `Set.has` por identificador.
 */
export function deprecatedUseDiagnostics(ctx: CursorContext, resolver: Resolver): ParseDiagnostic[] {
  const index = resolver.index;
  const walker = contextWalker(ctx);
  const out: ParseDiagnostic[] = [];
  for (let line = 0; line < ctx.lines.length; line++) {
    const s = ctx.scanned[line];
    if (!s || s.isComment || s.isText || !s.code) continue;
    const text = ctx.lines[line] ?? '';
    const limit = s.commentStart >= 0 ? s.commentStart : text.length;
    IDENT_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = IDENT_RE.exec(text))) {
      const char = m.index;
      if (char >= limit) break;
      const word = m[0];
      if (!index.maybeDeprecated(word)) continue;
      if (s.strings.some((st) => char >= st.start && char < st.end)) continue;
      // La declaración ya la marca N0: acá importan los usos.
      if (esLaDeclaracion(ctx, line, char, word)) continue;
      const at = walker.at(line, char);
      if (!at) continue;
      const target = resolver.resolveAt(at);
      if (!target || target.heuristic) continue;
      const decl = target.members?.[0]?.decl;
      if (!decl?.doc?.deprecated) continue;
      out.push({
        code: DEPRECATED_USE,
        message: `Obsoleto: ${symbolName({ name: decl.name, className: target.members![0].owner?.decl.name })} está marcado como [Obsoleto].`,
        range: { start: { line, character: char }, end: { line, character: char + word.length } },
        tags: [DiagnosticTag.Deprecated],
      });
    }
  }
  return out;
}

/** La línea donde el método o la propiedad se declara, que no es un uso. */
function esLaDeclaracion(ctx: CursorContext, line: number, char: number, word: string): boolean {
  const enRango = (ms: { name: string; nameRange: { start: { line: number; character: number } } }[]): boolean =>
    ms.some((mm) => mm.name.toLowerCase() === word.toLowerCase() && mm.nameRange.start.line === line && mm.nameRange.start.character === char);
  if (enRango(ctx.parsed.procedures)) return true;
  return ctx.parsed.classes.some((c) => enRango(c.members));
}
