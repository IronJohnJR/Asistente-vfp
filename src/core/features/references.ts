/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

import * as fs from 'fs';
import { Location } from 'vscode-languageserver-types';
import { ParsedFile } from '../model';
import { ClassEntry, FileEntry, MemberEntry, SymbolIndex } from '../index/symbolIndex';
import { decodePrg, splitLines } from '../text/encoding';
import { logicalLineAt, toOffset } from '../text/logicalLines';
import { scanLines } from '../text/scanner';
import { uriToPath } from '../uri';
import type { HostApi, ResolvedTarget } from '../plugin';
import { buildCursorContext, CursorContext, wordAt } from './resolve';
import { contextAt, escapeRe } from './context';

export interface ReferenceResult {
  exact: Location[];
  heuristic: Location[];
  /** Literales de texto cuyo contenido es exactamente el nombre. Solo con `stringHits`. */
  strings: Location[];
}

export interface ReferenceOptions {
  /** Solo este archivo (Document Highlight): sin filtros de archivos. */
  onlyUri?: string;
  /** Incluir las referencias de receptor desconocido, al final. */
  includeHeuristic?: boolean;
  /**
   * Devolver aparte los literales de texto cuyo contenido es exactamente el nombre
   * (`pemstatus(loX, "Arrancar", 5)`). Sin esto se descartan, que es lo que necesitan Find
   * References y Document Highlight: un texto que se escribe igual no es un uso.
   */
  stringHits?: boolean;
}

/**
 * Referencias a una clase o a un método (o propiedad).
 *
 * Clase: `AS Clase`, `DEFINE CLASS … AS Clase`, `createobject("Clase")` y los literales que un plugin
 * resuelva a esa clase (las fábricas de un framework). Método: llamadas `x.Metodo(` cuyo receptor se
 * infiere de la jerarquía (exactas) o se desconoce (heurísticas).
 */
export async function findReferences(
  target: ResolvedTarget,
  api: HostApi,
  includeDeclaration: boolean,
  opts: ReferenceOptions = {},
): Promise<ReferenceResult> {
  const result: ReferenceResult = { exact: [], heuristic: [], strings: [] };
  const index = api.index;
  let name: string;
  let classTarget: ClassEntry | undefined;
  let memberTarget: MemberEntry | undefined;
  if (target.kind === 'class' && target.classes?.length) {
    classTarget = target.classes[0];
    name = classTarget.decl.name;
    if (includeDeclaration) result.exact.push(Location.create(classTarget.decl.uri, classTarget.decl.nameRange));
  } else if (target.kind === 'member' && target.members?.length && target.members[0].owner && !target.heuristic) {
    memberTarget = target.members[0];
    name = memberTarget.decl.name;
    if (includeDeclaration) result.exact.push(Location.create(memberTarget.decl.uri, memberTarget.decl.nameRange));
  } else if ((target.kind === 'procedure' || target.kind === 'member') && target.members?.length) {
    memberTarget = target.members[0];
    name = memberTarget.decl.name;
  } else {
    return result;
  }

  // Jerarquía relevante para métodos: el dueño, sus ancestros y sus subclases.
  const related = new Set<string>();
  if (memberTarget?.owner) {
    related.add(memberTarget.owner.decl.name.toLowerCase());
    for (const a of index.ancestors(memberTarget.owner)) related.add(a.decl.name.toLowerCase());
    for (const d of index.descendants(memberTarget.owner.decl.name)) related.add(d.decl.name.toLowerCase());
  }

  const needle = name.toLowerCase();
  const wordRe = new RegExp(`\\b${escapeRe(name)}\\b`, 'gi');
  const files = filesToSearch(index, api, opts);

  for (const f of files) {
    let text = await api.getText(f.uri).catch(() => undefined);
    if (text === undefined) {
      try {
        text = decodePrg(await fs.promises.readFile(uriToPath(f.uri)));
      } catch {
        continue;
      }
    }
    if (!text.toLowerCase().includes(needle)) continue;
    const lines = splitLines(text);
    const scanned = scanLines(lines);
    const parsed: ParsedFile = f.parsed;
    let base: CursorContext | undefined;
    const contextFor = (position: { line: number; character: number }) => {
      if (!base) base = buildCursorContext(f.uri, text!, parsed, position, index, f.layer);
      return base;
    };

    lines.forEach((lineText, lineNo) => {
      const s = scanned[lineNo];
      if (s.isComment || s.isText) return;
      wordRe.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = wordRe.exec(lineText))) {
        const ll = logicalLineAt(scanned, lineNo);
        if (!ll) continue;
        const offset = toOffset(ll, lineNo, m.index);
        if (s.commentStart >= 0 && m.index >= s.commentStart) continue;
        const range = { start: { line: lineNo, character: m.index }, end: { line: lineNo, character: m.index + name.length } };
        const loc = Location.create(f.uri, range);
        const inString = ll.strings.find((st) => offset > st.start && offset < st.end);
        const before = ll.masked.substring(0, offset);

        if (classTarget) {
          if (inString) {
            // El literal puede nombrar la clase de otra forma (el nombre corto de una fábrica): se
            // resuelve con el mismo camino que F12 y se compara la clase que sale.
            const position = { line: lineNo, character: inString.start + 1 };
            const ctx = contextAt(contextFor(position), position, ll, inString.start + 1, index, f);
            const t = api.resolver.resolveAt(ctx);
            if (t?.kind === 'class' && t.classes?.some((c) => c.decl.name.toLowerCase() === needle)) result.exact.push(loc);
            continue;
          }
          if (/\b(as|of)\s+$/i.test(before) || /\bdefine\s+class\s+\w+\s+as\s+$/i.test(before)) {
            if (f.uri === classTarget.decl.uri && range.start.line === classTarget.decl.nameRange.start.line) continue;
            result.exact.push(loc);
          } else if (!/\.\s*$/.test(before) && !/^\s*define\s+class\s+$/i.test(before)) {
            result.heuristic.push(loc);
          }
          continue;
        }

        // Método / procedimiento
        if (inString) {
          if (opts.stringHits && inString.value.toLowerCase() === needle) result.strings.push(loc);
          continue;
        }
        if (memberTarget && f.uri === memberTarget.decl.uri && range.start.line === memberTarget.decl.nameRange.start.line) continue;
        const dot = /\.\s*$/.test(before);
        if (!dot) {
          // Declaración de un override, o llamada a un procedimiento suelto.
          if (/\b(function|procedure|func|proc)\s+$/i.test(before)) continue;
          if (!memberTarget?.owner && /^\s*\(/.test(ll.masked.substring(offset + name.length))) result.exact.push(loc);
          continue;
        }
        if (!memberTarget?.owner) continue;
        const position = { line: lineNo, character: m.index + 1 };
        const ctx = contextAt(contextFor(position), position, ll, offset + 1, index, f);
        const w = wordAt(lineText, m.index + 1);
        if (!w) continue;
        const t = api.resolver.resolveAt(ctx);
        if (t?.kind === 'member' && !t.heuristic && t.members?.length) {
          const owner = t.members[0].owner?.decl.name.toLowerCase();
          if (owner && related.has(owner)) result.exact.push(loc);
        } else if (t?.kind === 'member' && t.heuristic) {
          if (t.receiverType) {
            // Tipo conocido pero sin el miembro: no es esta jerarquía.
            if (t.receiverType.classNames.some((cn) => related.has(cn.toLowerCase()))) result.exact.push(loc);
          } else if (opts.includeHeuristic !== false) {
            result.heuristic.push(loc);
          }
        }
      }
    });
  }
  return result;
}

/** Los archivos donde buscar: uno solo, o todo el índice menos lo que los plugins dejen afuera. */
function filesToSearch(index: SymbolIndex, api: HostApi, opts: ReferenceOptions): FileEntry[] {
  if (opts.onlyUri) {
    const f = index.getFile(opts.onlyUri);
    return f ? [f] : [];
  }
  const files: FileEntry[] = [];
  const excluders = api.plugins().filter((p) => p.excludeFromSearch);
  for (const f of index.allFiles()) {
    if (!f.uri.startsWith('file:')) continue;
    // Solo se le leyeron los encabezados: el cuerpo no está, buscar ahí daría resultados a medias.
    if (f.parsed.headersOnly) continue;
    if (excluders.some((p) => p.excludeFromSearch!(f.uri, api))) continue;
    files.push(f);
  }
  return files;
}
