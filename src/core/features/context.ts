/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

import type { LayerInfo, FileEntry, SymbolIndex } from '../index/symbolIndex';
import type { Rng } from '../model';
import { logicalLineAt, toOffset, type LogicalLine } from '../text/logicalLines';
import type { CursorContext } from './resolve';

/**
 * Reutiliza el contexto de un archivo (líneas ya escaneadas) para otra posición.
 * Evita re-escanear el archivo por cada palabra (References, Inlay Hints, Highlight, Call Hierarchy).
 */
export function contextAt(
  base: CursorContext,
  position: { line: number; character: number },
  ll: LogicalLine,
  offset: number,
  index: SymbolIndex,
  file: FileEntry | { layer: LayerInfo },
): CursorContext {
  const line = position.line;
  const clsDecl = base.parsed.classes.find((c) => c.range.start.line <= line && line <= c.range.end.line);
  const cls = clsDecl
    ? (index.classEntries(clsDecl.name, { includeDownstream: true }).find((e) => e.decl.uri === base.uri) ?? { decl: clsDecl, layer: file.layer })
    : undefined;
  const pool = clsDecl ? clsDecl.members : base.parsed.procedures;
  const member = pool.find((mm) => mm.kind !== 'property' && mm.kind !== 'object' && mm.range.start.line <= line && line <= mm.range.end.line);
  return { ...base, position, ll, offset, cls, member };
}

/** Escapa un texto para meterlo en una expresión regular. */
export function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Alcance de una variable en el archivo: su método si está declarada, todo el archivo si no
 * (las globales del framework, que resuelven los plugins).
 */
export function variableScope(ctx: CursorContext, declarada: boolean): { startLine: number; endLine: number } {
  if (declarada && ctx.member) return { startLine: ctx.member.range.start.line, endLine: ctx.member.range.end.line };
  return { startLine: 0, endLine: ctx.lines.length - 1 };
}

/** Una aparición del nombre de una variable en el texto. */
export interface VariableOccurrence {
  range: Rng;
  /** Está dentro de un literal de texto (el rename la ofrece como cambio a confirmar). */
  inString: boolean;
}

/**
 * Apariciones de una variable entre dos líneas, sin distinguir mayúsculas.
 * Deja afuera los comentarios y los miembros de otro objeto (`algo.nombre`), pero no `m.nombre`,
 * que en VFP es la misma variable. Lo usan Document Highlight (que descarta los strings) y el
 * rename (que los separa para pedir confirmación).
 */
export function variableOccurrences(ctx: CursorContext, word: string, scope: { startLine: number; endLine: number }): VariableOccurrence[] {
  const re = new RegExp(`\\b${escapeRe(word)}\\b`, 'gi');
  const out: VariableOccurrence[] = [];
  for (let line = scope.startLine; line <= scope.endLine && line < ctx.lines.length; line++) {
    const s = ctx.scanned[line];
    if (s.isComment || s.isText) continue;
    const lineText = ctx.lines[line];
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(lineText))) {
      if (s.commentStart >= 0 && m.index >= s.commentStart) continue;
      const ll = logicalLineAt(ctx.scanned, line);
      if (!ll) continue;
      const offset = toOffset(ll, line, m.index);
      const inString = ll.strings.some((st) => offset > st.start && offset < st.end);
      if (!inString) {
        const before = ll.masked.substring(0, offset);
        if (/\.\s*$/.test(before) && !/\bm\s*\.\s*$/i.test(before)) continue;
      }
      out.push({ range: { start: { line, character: m.index }, end: { line, character: m.index + word.length } }, inString });
    }
  }
  return out;
}
