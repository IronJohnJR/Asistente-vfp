/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

import { CodeAction, CodeActionKind, type Diagnostic } from 'vscode-languageserver-types';
import {
  declareLocalFix,
  dropLocalFix,
  eolOf,
  generateNoteFix,
  noteFixes,
  semicolonFix,
  splitLines,
  suppressionFix,
  type CursorContext,
  type Fix,
  type NoteSettings,
  type Rng,
} from 'asistente-core';

/** Pasa una corrección del núcleo al formato del editor. */
export function toCodeAction(uri: string, fix: Fix, diagnostics: Diagnostic[], kind: CodeActionKind = CodeActionKind.QuickFix): CodeAction {
  return {
    title: fix.title,
    kind,
    diagnostics,
    ...(fix.preferred ? { isPreferred: true } : {}),
    edit: { changes: { [uri]: fix.edits } },
  };
}

const quickFix = (uri: string, d: Diagnostic, fix: Fix | undefined): CodeAction | undefined => fix && toCodeAction(uri, fix, [d]);

/** Quick fix de D2: quitar el `;` final del comentario. */
export function removeSemicolonFix(uri: string, diagnostic: Diagnostic, lineText: string): CodeAction | undefined {
  return quickFix(uri, diagnostic, semicolonFix(diagnostic, lineText));
}

/** Quick fix de L1: declarar la variable como `local` en el método. */
export function addLocalFix(uri: string, diagnostic: Diagnostic, eol = '\n'): CodeAction | undefined {
  return quickFix(uri, diagnostic, declareLocalFix(diagnostic, eol));
}

/** Quick fix «Quitar `lnX` del local». */
export function removeLocalFix(uri: string, diagnostic: Diagnostic, lines: string[]): CodeAction | undefined {
  return quickFix(uri, diagnostic, dropLocalFix(diagnostic, lines));
}

/** Quick fix «Suprimir X en esta línea». */
export function suppressFix(uri: string, diagnostic: Diagnostic, lines: string[], prefix?: string, eol?: string): CodeAction | undefined {
  return quickFix(uri, diagnostic, suppressionFix(diagnostic, lines, prefix, eol));
}

/** Quick fixes de `NOTE`: poner la categoría, agregar los parámetros que faltan, generarlo desde la firma. */
export function noteCodeActions(uri: string, diagnostics: Diagnostic[], range: Rng, text: string, ctx: CursorContext | undefined, s: NoteSettings): CodeAction[] {
  const lines = splitLines(text);
  const eol = eolOf(text);
  const actions = diagnostics.flatMap((d) => noteFixes(d, lines, s.categories, eol).map((f) => toCodeAction(uri, f, [d])));
  const generar = ctx && generateNoteFix(ctx.parsed, range.start.line, lines, s.categories, eol);
  if (generar) {
    actions.push(toCodeAction(uri, generar, diagnostics.filter((d) => d.code === 'N6'), CodeActionKind.RefactorRewrite));
  }
  return actions;
}
