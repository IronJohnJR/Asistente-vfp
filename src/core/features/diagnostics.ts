/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

import { CodeAction, CodeActionKind, Diagnostic, DiagnosticSeverity, DiagnosticTag, TextEdit } from 'vscode-languageserver-types';
import { ParseDiagnostic } from '../model';
import { RuleRegistry, type RuleSeverity } from './rules';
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

const SEVERITY: Record<Exclude<RuleSeverity, 'off'>, DiagnosticSeverity> = {
  error: DiagnosticSeverity.Error,
  warning: DiagnosticSeverity.Warning,
  information: DiagnosticSeverity.Information,
  hint: DiagnosticSeverity.Hint,
};

/** De dónde salen la severidad y el link a la documentación de cada regla. */
export interface RuleContext {
  rules: RuleRegistry;
  /** URL del README de esta distribución. Sin ella, el diagnóstico no lleva link. */
  docBaseUrl?: string;
}

/** Severidad con la que se publica una ocurrencia, o undefined si la regla está apagada. */
function severityOf(d: ParseDiagnostic, rules?: RuleRegistry): Exclude<RuleSeverity, 'off'> | undefined {
  // Una regla sin registrar sale como advertencia: es visible, y P3.7 hace que no pase inadvertida.
  const s = d.severity ?? rules?.severityOf(d.code) ?? 'warning';
  return s === 'off' ? undefined : s;
}

/**
 * Pasa un diagnóstico al formato del editor. Devuelve `undefined` cuando la regla está en `off`: eso
 * es lo que significa apagarla, que no se publique.
 */
export function toLspDiagnostic(d: ParseDiagnostic, source = DIAGNOSTIC_SOURCE, ctx?: RuleContext): Diagnostic | undefined {
  const severity = severityOf(d, ctx?.rules);
  if (!severity) return undefined;
  const anchor = ctx?.rules.get(d.code)?.docAnchor;
  return {
    range: d.range,
    severity: SEVERITY[severity],
    code: d.code,
    codeDescription: ctx?.docBaseUrl && anchor ? { href: `${ctx.docBaseUrl}#${anchor}` } : undefined,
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
