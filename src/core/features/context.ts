/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

import type { LayerInfo, FileEntry, SymbolIndex } from '../index/symbolIndex';
import type { ClassDecl, MemberDecl, Rng } from '../model';
import { logicalLineAt, toOffset, type LogicalLine } from '../text/logicalLines';
import { memberLocals } from '../parser/prgParser';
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

/**
 * Recorrido del archivo palabra por palabra, con el contexto de cada posición.
 *
 * Lo usan los semantic tokens y la regla `N7`: las dos pasadas necesitan, para cada identificador, la
 * línea lógica, la clase y el método donde está. Calcular eso por palabra sería cuadrático, así que va
 * cacheado por línea, y las variables del método —que el índice no guarda— una sola vez por método.
 */
export interface ContextWalker {
  /** La línea lógica que empieza en `line`, o la que la contiene. */
  ll(line: number): LogicalLine | undefined;
  classAt(line: number): ClassDecl | undefined;
  /** El método de esa línea, con sus variables ya calculadas. */
  memberAt(line: number): MemberDecl | undefined;
  /** El contexto en esa posición, o undefined si la línea no es código. */
  at(line: number, char: number): CursorContext | undefined;
}

export function contextWalker(ctx: CursorContext): ContextWalker {
  const llCache = new Map<number, LogicalLine | undefined>();
  const ll = (line: number): LogicalLine | undefined => {
    if (llCache.has(line)) return llCache.get(line);
    const v = logicalLineAt(ctx.scanned, line);
    llCache.set(line, v);
    return v;
  };

  const clsCache = new Map<number, ClassDecl | undefined>();
  const classAt = (line: number): ClassDecl | undefined => {
    if (clsCache.has(line)) return clsCache.get(line);
    const v = ctx.parsed.classes.find((c) => c.range.start.line <= line && line <= c.range.end.line);
    clsCache.set(line, v);
    return v;
  };

  const localsCache = new Map<MemberDecl, MemberDecl>();
  const memberAt = (line: number): MemberDecl | undefined => {
    const cls = classAt(line);
    const candidates = cls ? cls.members : ctx.parsed.procedures;
    const m = candidates.find(
      (x) => (x.kind === 'method' || x.kind === 'procedure' || x.kind === 'function') && x.range.start.line <= line && line <= x.range.end.line,
    );
    if (!m) return undefined;
    if (m.locals) return m;
    let withLocals = localsCache.get(m);
    if (!withLocals) {
      withLocals = { ...m, locals: memberLocals(ctx.lines, m) };
      localsCache.set(m, withLocals);
    }
    return withLocals;
  };

  const at = (line: number, char: number): CursorContext | undefined => {
    const logical = ll(line);
    if (!logical) return undefined;
    const posicion: CursorContext = {
      ...ctx,
      position: { line, character: char },
      ll: logical,
      offset: toOffset(logical, line, char),
      cls: ctx.cls,
      member: memberAt(line),
    };
    const clsDecl = classAt(line);
    if (clsDecl && (!posicion.cls || posicion.cls.decl.name !== clsDecl.name)) {
      posicion.cls = { decl: clsDecl, layer: ctx.cls?.layer ?? { id: 'local', label: 'local', priority: 0, role: 'source' } };
    }
    return posicion;
  };

  return { ll, classAt, memberAt, at };
}
