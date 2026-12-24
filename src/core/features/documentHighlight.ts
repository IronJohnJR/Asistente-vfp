/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

import { DocumentHighlight, DocumentHighlightKind } from 'vscode-languageserver-types';
import type { Rng } from '../model';
import type { HostApi, ResolvedTarget } from '../plugin';
import type { CursorContext } from './resolve';
import { variableOccurrences, variableScope } from './context';
import { findReferences } from './references';

const DECL_RE = /\b(local|public|private|lparameters|parameters)\b/i;

/**
 * Usos del símbolo bajo el cursor en el archivo actual.
 * Misma semántica que Find References (receptor de la jerarquía), limitada al documento.
 */
export async function documentHighlights(ctx: CursorContext, api: HostApi): Promise<DocumentHighlight[]> {
  const target = api.resolver.resolveAt(ctx);
  if (!target || target.kind === 'none' || target.kind === 'file' || target.heuristic) return [];
  if (/^(this|thisform|thisformset)$/i.test(target.word)) return [];
  if (target.kind === 'variable') return variableHighlights(ctx, target);
  const refs = await findReferences(target, api, true, { onlyUri: ctx.uri });
  const seen = new Set<string>();
  const out: DocumentHighlight[] = [];
  for (const l of refs.exact) {
    if (l.uri !== ctx.uri) continue;
    const key = `${l.range.start.line}:${l.range.start.character}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(DocumentHighlight.create(l.range, kindAt(ctx, l.range)));
  }
  return out.sort((a, b) => a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character);
}

/** `Write` si es el lado izquierdo de una asignación; `Text` en una declaración; `Read` en el resto. */
function kindAt(ctx: CursorContext, r: Rng): DocumentHighlightKind {
  const text = ctx.lines[r.start.line] ?? '';
  const before = text.substring(0, r.start.character);
  const after = text.substring(r.end.character);
  if (/^\s*=(?!=)/.test(after) && /^\s*((m|this)\s*\.\s*|\.\s*)?$/i.test(before)) return DocumentHighlightKind.Write;
  if (DECL_RE.test(before) && !/[=(]/.test(before)) return DocumentHighlightKind.Text;
  return DocumentHighlightKind.Read;
}

/** Variables: locales y parámetros dentro de su método; las sin declaración, en todo el archivo. */
function variableHighlights(ctx: CursorContext, target: ResolvedTarget): DocumentHighlight[] {
  // El mismo recorrido que usa el rename; acá los usos dentro de un string no se resaltan.
  return variableOccurrences(ctx, target.word, variableScope(ctx, !!target.variable))
    .filter((o) => !o.inString)
    .map((o) => DocumentHighlight.create(o.range, kindAt(ctx, o.range)));
}
