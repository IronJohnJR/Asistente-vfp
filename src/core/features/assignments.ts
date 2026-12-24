/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

import type { Rng } from '../model';
import type { FileEntry, SymbolIndex } from '../index/symbolIndex';
import type { HostApi, TypeResult, VfpPlugin } from '../plugin';
import { DEFAULT_CALL_NAMES, findClosingParen, splitTopLevel } from '../parser/prgParser';
import { readPrgSync, splitLines } from '../text/encoding';
import { scanCode, scanLines, type ScannedLine } from '../text/scanner';
import { uriToPath } from '../uri';
import { chainBefore, type CursorContext, type Resolver } from './resolve';

const CALL_RE = /([A-Za-z_]\w*)\s*\(/g;

/** Tope de recursión: el lado derecho de una asignación puede llevar a otra asignación. */
const MAX_DEPTH = 4;

/** Líneas de un archivo del índice, cacheadas mientras su entrada no cambie (se reemplaza al reindexar). */
const sourceCache = new WeakMap<FileEntry, { lines: string[]; scanned: ScannedLine[] } | null>();

function sourceOf(index: SymbolIndex, uri: string): { lines: string[]; scanned: ScannedLine[] } | undefined {
  const entry = index.getFile(uri);
  if (!entry || entry.parsed.headersOnly) return undefined;
  let src = sourceCache.get(entry);
  if (src === undefined) {
    try {
      const lines = splitLines(readPrgSync(uriToPath(uri)));
      src = { lines, scanned: scanLines(lines) };
    } catch {
      src = null;
    }
    sourceCache.set(entry, src);
  }
  return src ?? undefined;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Tipo de una variable o propiedad que no se declaró con `AS`, deducido de lo que se le asignó.
 * Es lo que hace legible el código VFP que crea objetos en runtime: `loX = createobject("Clase")`,
 * `this.oX = this.CrearAlgo()`. Un plugin puede resolver lados derechos que el núcleo no conoce
 * (las fábricas de un framework) con el gancho `assignedFrom`.
 */
export class Assignments {
  private depth = 0;

  constructor(
    private readonly resolver: Resolver,
    private readonly plugins: () => VfpPlugin[],
    private readonly api: () => HostApi,
  ) {}

  /** Tipo del lado derecho de una asignación. */
  rhsType(rhs: string, ctx: CursorContext): TypeResult | undefined {
    if (this.depth > MAX_DEPTH) return undefined;
    for (const p of this.plugins()) {
      const t = p.assignedFrom?.(rhs, ctx, this.api());
      if (t?.classNames.length) return t;
    }
    const { masked, strings } = scanCode(rhs);
    CALL_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = CALL_RE.exec(masked))) {
      if (!DEFAULT_CALL_NAMES.includes(m[1].toLowerCase())) continue;
      const open = m.index + m[0].length - 1;
      const close = findClosingParen(masked, open);
      const parts = splitTopLevel(masked, open + 1, close < 0 ? masked.length : close);
      if (!parts.length) return undefined;
      const raw = masked.substring(parts[0].start, parts[0].end);
      const s = parts[0].start + (raw.length - raw.trimStart().length);
      const e = parts[0].start + raw.trimEnd().length;
      const name = strings.find((st) => st.start === s && st.end === e)?.value;
      // Con punto es una clase COM o .NET: no está en el índice y no se inventa un tipo.
      if (!name || name.includes('.')) return undefined;
      const index = this.resolver.index;
      return index.hasClass(name) ? { classNames: [index.getClass(name)!.decl.name], note: `${m[1]}("${name}")` } : undefined;
    }
    // Encadenamiento: `this.ObtenerColaborador()`, `loX.oY`.
    const simple = /^\s*([\w.]+(?:\(\s*\))?)\s*$/.exec(masked.replace(/\([^()]*\)/g, '()'));
    if (simple) {
      const expr = simple[1];
      const chain = chainBefore(expr + '.', expr.length);
      if (chain && chain.length) {
        this.depth++;
        try {
          return this.resolver.resolveChainType(chain, ctx);
        } finally {
          this.depth--;
        }
      }
    }
    return undefined;
  }

  /**
   * Última asignación `name = …` antes del cursor dentro del método actual.
   * Incluye la línea del cursor si está parado en el lado izquierdo (`loX| = createobject(…)`).
   */
  variable(name: string, ctx: CursorContext): TypeResult | undefined {
    if (!ctx.member) return undefined;
    const re = new RegExp(`^\\s*(?:m\\.)?${escapeRe(name)}\\s*=(?!=)(.*)$`, 'i');
    const start = ctx.member.range.start.line;
    for (let line = Math.min(ctx.position.line, ctx.lines.length - 1); line > start; line--) {
      const s = ctx.scanned[line];
      if (s.isComment || s.isText) continue;
      const m = re.exec(s.code);
      if (!m) continue;
      if (line === ctx.position.line && ctx.position.character > m[0].length - m[1].length - 1) continue;
      // El lado derecho ve las asignaciones anteriores: `loX = loX.Metodo()` usa el loX de antes.
      return this.rhsType(m[1], { ...ctx, position: { line: line - 1, character: 0 } });
    }
    return undefined;
  }

  /**
   * `this.oX = …` en cualquier método de la clase actual y, si no está, en sus ancestros con fuente
   * (lo habitual: la propiedad se crea una sola vez, en el Init de la clase base).
   */
  property(prop: string, ctx: CursorContext): TypeResult | undefined {
    if (!ctx.cls) return undefined;
    const index = this.resolver.index;
    const p = escapeRe(prop);
    const re = new RegExp(`^\\s*this\\.${p}\\s*=(?!=)(.*)$`, 'i');
    // Dentro de `with this`: `.oX = …`
    const reWith = new RegExp(`^\\s*\\.${p}\\s*=(?!=)(.*)$`, 'i');
    const scan = (lines: string[], scanned: ScannedLine[], range: Rng): TypeResult | undefined => {
      const withStack: boolean[] = [];
      for (let line = range.start.line; line <= range.end.line && line < lines.length; line++) {
        const s = scanned[line];
        if (s.isComment || s.isText) continue;
        const w = /^\s*with\s+([\w.]+)/i.exec(s.code);
        if (w) {
          withStack.push(/^(m\.)?this$/i.test(w[1]));
          continue;
        }
        if (/^\s*endwith\b/i.test(s.code)) {
          withStack.pop();
          continue;
        }
        const m = re.exec(s.code) ?? (withStack[withStack.length - 1] ? reWith.exec(s.code) : null);
        if (m) {
          const t = this.rhsType(m[1], ctx);
          if (t) return t;
        }
      }
      return undefined;
    };
    if (ctx.cls.decl.uri === ctx.uri) {
      const t = scan(ctx.lines, ctx.scanned, ctx.cls.decl.range);
      if (t) return t;
    }
    for (const a of index.ancestors(ctx.cls)) {
      const uri = a.fileUri ?? a.decl.uri;
      if (!uri.startsWith('file:') || a.decl.approximate) continue;
      const src = sourceOf(index, uri);
      if (!src) continue;
      const t = scan(src.lines, src.scanned, a.decl.range);
      if (t) return t;
    }
    return undefined;
  }
}
