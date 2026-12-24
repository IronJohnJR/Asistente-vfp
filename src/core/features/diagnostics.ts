/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

import { CodeAction, CodeActionKind, Diagnostic, DiagnosticSeverity, DiagnosticTag, TextEdit } from 'vscode-languageserver-types';
import { ParseDiagnostic } from '../model';
import type { AddLocalData } from './undeclaredVariables';

/**
 * Cómo se escribe un mensaje de diagnóstico (P2.5): **`<Problema>: <detalle>.`** El problema es una
 * etiqueta nominal corta, no una oración; el detalle es una sola oración terminada en punto; los símbolos
 * van como `Clase.Metodo` y los literales entre comillas. El código no se nombra: el editor lo muestra
 * aparte. `test/mensajes.test.ts` lo verifica en todos los mensajes que producen los fixtures.
 */
/** `Clase.Metodo`, o solo el nombre si la declaración no está dentro de una clase. */
export function symbolName(decl: { name: string; className?: string }): string {
  return decl.className ? `${decl.className}.${decl.name}` : decl.name;
}

export const DIAGNOSTIC_SOURCE = 'Asistente VFP';

const SEVERITY: Record<ParseDiagnostic['severity'], DiagnosticSeverity> = {
  error: DiagnosticSeverity.Error,
  warning: DiagnosticSeverity.Warning,
  info: DiagnosticSeverity.Information,
  hint: DiagnosticSeverity.Hint,
};

export function toLspDiagnostic(d: ParseDiagnostic, source = DIAGNOSTIC_SOURCE): Diagnostic {
  return {
    range: d.range,
    severity: SEVERITY[d.severity],
    code: d.code,
    source,
    message: d.message,
    data: d.data,
    tags: d.tags as DiagnosticTag[] | undefined,
    relatedInformation: d.related?.map((r) => ({ location: { uri: r.uri, range: r.range }, message: r.message })),
  };
}

/** Quick fix de D2: quitar el `;` final del comentario. */
export function removeSemicolonFix(uri: string, diagnostic: Diagnostic, lineText: string): CodeAction | undefined {
  const data = diagnostic.data as { kind?: string; line: number; character: number } | undefined;
  if (data?.kind !== 'removeTrailingSemicolon') return undefined;
  let end = data.character + 1;
  while (end < lineText.length && /\s/.test(lineText[end])) end++;
  let start = data.character;
  while (start > 0 && /[ \t]/.test(lineText[start - 1])) start--;
  return {
    title: "Quitar el ';' final del comentario",
    kind: CodeActionKind.QuickFix,
    diagnostics: [diagnostic],
    isPreferred: true,
    edit: {
      changes: {
        [uri]: [TextEdit.del({ start: { line: data.line, character: start }, end: { line: data.line, character: end } })],
      },
    },
  };
}

/** Quick fix de L1: declarar la variable como `local` en el método. */
export function addLocalFix(uri: string, diagnostic: Diagnostic, eol = '\n'): CodeAction | undefined {
  const data = diagnostic.data as AddLocalData | undefined;
  if (data?.kind !== 'addLocal') return undefined;
  const edit = data.append
    ? TextEdit.insert(data.append, `, ${data.name}`)
    : data.insert
      ? TextEdit.insert({ line: data.insert.line, character: 0 }, `${data.insert.indent}local ${data.name}${eol}`)
      : undefined;
  if (!edit) return undefined;
  return {
    title: `Declarar ${data.name} como local`,
    kind: CodeActionKind.QuickFix,
    diagnostics: [diagnostic],
    isPreferred: true,
    edit: { changes: { [uri]: [edit] } },
  };
}
