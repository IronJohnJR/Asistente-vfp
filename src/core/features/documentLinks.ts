/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

import * as fs from 'fs';
import * as path from 'path';
import { DocumentLink } from 'vscode-languageserver-types';
import { AuxFile, SymbolIndex } from '../index/symbolIndex';
import { isKeyword } from '../parser/prgParser';
import { buildLogicalLines, LogicalLine, toPosition } from '../text/logicalLines';
import { baseNameNoExt, pathToUri, uriToPath } from '../uri';
import type { CursorContext } from './resolve';

const INCLUDE_RE = /^\s*#\s*include\s+/i;
/** `of lib.prg` de `define class`, `local … as X of Y` y del retorno de una función. */
const OF_RE = /\bof\s+("[^"]*"|'[^']*'|[\w.\\:$-]+)/gi;
const SET_RE = /^\s*set\s+(\w+)\s+to\b(.*)$/i;
/** `do archivo`, menos las estructuras de control y `do form` (el .scx no se indexa). */
const DO_RE = /^\s*do\s+(?!case\b|whil\w*\b|form\b)("[^"]*"|'[^']*'|[\w.\\:$-]+)/i;
/** Palabras que pueden seguir al nombre en un `SET … TO` y no son archivos. */
const SET_KEYWORDS = ['additive', 'alias', 'in'];

function unquote(token: string): string {
  return /^["']/.test(token) ? token.slice(1, -1) : token;
}

/** Rango físico de un tramo de la línea lógica. */
function rangeOf(ll: LogicalLine, start: number, end: number): DocumentLink['range'] {
  return { start: toPosition(ll, start), end: toPosition(ll, end) };
}

interface Target {
  uri: string;
  /** Ruta mostrada en el tooltip. */
  label: string;
  /** Archivos distintos con ese nombre. */
  count: number;
  /** Capa del que se abre, cuando hay más de uno. */
  layer?: string;
}

/** Archivo real detrás de una uri del índice: un .vcx aporta una uri por clase. */
function realFile(uri: string, index: SymbolIndex): string {
  const entry = index.getFile(uri);
  const name = typeof entry?.lookupName === 'string' ? entry.lookupName : undefined;
  return (name ?? (uri.startsWith('file:') ? uriToPath(uri) : uri)).toLowerCase();
}

/** Archivo indexado (.prg o .vcx) con ese nombre, el de capa más prioritaria primero. */
function indexedFile(token: string, index: SymbolIndex): Target | undefined {
  const uris = index.filesNamed(baseNameNoExt(token));
  if (!uris.length) return undefined;
  const ext = /\.(\w+)$/.exec(token)?.[1]?.toLowerCase();
  // Agrupadas por archivo real: el tooltip cuenta archivos, no clases de un .vcx.
  const groups = new Map<string, string[]>();
  for (const u of uris) {
    const key = realFile(u, index);
    const list = groups.get(key);
    if (list) list.push(u);
    else groups.set(key, [u]);
  }
  let keys = [...groups.keys()];
  // Si el nombre trae extensión, gana el archivo que la tiene.
  if (ext) {
    const same = keys.filter((k) => k.endsWith(`.${ext}`));
    if (same.length) keys = same;
  }
  const priority = (key: string): number => {
    const uri = groups.get(key)![0];
    return index.getFile(uri)?.layer.priority ?? Number.MAX_SAFE_INTEGER;
  };
  keys.sort((a, b) => priority(a) - priority(b));
  const uri = groups.get(keys[0])![0];
  return { uri, label: keys[0], count: keys.length, layer: index.getFile(uri)?.layer.label };
}

/** `#include`: primero relativo al archivo, después por nombre entre los `.h` indexados. */
function includedFile(token: string, ctx: CursorContext, index: SymbolIndex): Target | undefined {
  if (ctx.uri.startsWith('file:')) {
    const relative = path.resolve(path.dirname(uriToPath(ctx.uri)), token);
    try {
      if (fs.statSync(relative).isFile()) return { uri: pathToUri(relative), label: relative, count: 1 };
    } catch {
      // no está al lado del archivo: se busca en el índice
    }
  }
  const hits: AuxFile[] = index.auxFilesNamed(token);
  if (!hits.length) return undefined;
  return { uri: pathToUri(hits[0].path), label: hits[0].path, count: hits.length, layer: hits[0].layer.label };
}

function tooltip(t: Target): string {
  return t.count > 1 ? `${t.label} · ${t.count} archivos con ese nombre, se abre el de ${t.layer}` : t.label;
}

/**
 * E2.2: referencias a archivos clicables (`#include`, `OF lib.prg`, `SET PROCEDURE/CLASSLIB TO`,
 * `DO archivo` y el argumento de librería de `NewObject`). Lo que no existe no se linkea.
 */
export function documentLinks(ctx: CursorContext, index: SymbolIndex): DocumentLink[] {
  const out: DocumentLink[] = [];
  // Un mismo nombre se repite muchas veces en un archivo: cada uno se resuelve una sola vez
  // (el `#include` toca el disco y el del índice recorre los duplicados del nombre).
  const memo = new Map<string, Target | undefined>();
  const cached = (key: string, resolve: () => Target | undefined): Target | undefined => {
    const hit = memo.get(key);
    if (hit !== undefined || memo.has(key)) return hit;
    const value = resolve();
    memo.set(key, value);
    return value;
  };
  const indexed = (token: string): Target | undefined => cached(`i:${token.toLowerCase()}`, () => indexedFile(token, index));
  const included = (token: string): Target | undefined => cached(`h:${token.toLowerCase()}`, () => includedFile(token, ctx, index));
  const push = (ll: LogicalLine, start: number, end: number, target: Target | undefined): void => {
    if (!target) return;
    out.push({ range: rangeOf(ll, start, end), target: target.uri, tooltip: tooltip(target) });
  };

  for (const ll of buildLogicalLines(ctx.scanned)) {
    const code = ll.code;
    const masked = ll.masked;
    if (masked.trim() === '') continue;

    // #include archivo.h — el nombre puede venir entre comillas, así que se lee del código.
    const inc = INCLUDE_RE.exec(code);
    if (inc) {
      const rest = code.substring(inc[0].length);
      const m = /^("[^"]*"|'[^']*'|\S+)/.exec(rest.trim());
      if (m) {
        const start = inc[0].length + (rest.length - rest.trimStart().length);
        const quoted = /^["']/.test(m[1]);
        const token = unquote(m[1]);
        if (token) push(ll, start + (quoted ? 1 : 0), start + m[1].length - (quoted ? 1 : 0), included(token));
      }
      continue;
    }

    // SET PROCEDURE TO a, b ADDITIVE / SET CLASSLIB TO …
    const set = SET_RE.exec(masked);
    if (set && (isKeyword(set[1], 'procedure') || isKeyword(set[1], 'classlib'))) {
      const listStart = masked.length - set[2].length;
      let at = 0;
      for (const part of set[2].split(',')) {
        const m = /^\s*("[^"]*"|'[^']*'|[\w.\\:$-]+)/.exec(part);
        if (m) {
          const token = unquote(m[1]);
          // `(expresión)` no es un nombre, y el ADDITIVE final tampoco.
          if (token && !SET_KEYWORDS.some((k) => isKeyword(token, k))) {
            const quoted = /^["']/.test(m[1]);
            const start = listStart + at + m[0].length - m[1].length;
            push(ll, start + (quoted ? 1 : 0), start + m[1].length - (quoted ? 1 : 0), indexed(token));
          }
        }
        at += part.length + 1;
      }
      continue;
    }

    // DO archivo
    const doM = DO_RE.exec(masked);
    if (doM) {
      const quoted = /^["']/.test(doM[1]);
      const token = unquote(quoted ? code.substring(doM.index + doM[0].length - doM[1].length, doM.index + doM[0].length) : doM[1]);
      const start = doM.index + doM[0].length - doM[1].length;
      if (token) push(ll, start + (quoted ? 1 : 0), start + doM[1].length - (quoted ? 1 : 0), indexed(token));
    }

    // OF lib.prg (puede haber más de uno por línea lógica)
    OF_RE.lastIndex = 0;
    let of: RegExpExecArray | null;
    while ((of = OF_RE.exec(masked))) {
      const start = of.index + of[0].length - of[1].length;
      const quoted = /^["']/.test(of[1]);
      const token = unquote(code.substring(start, start + of[1].length));
      if (token) push(ll, start + (quoted ? 1 : 0), start + of[1].length - (quoted ? 1 : 0), indexed(token));
    }
  }

  // NewObject( "Clase", "lib.prg" ): el parser ya guardó el literal y su rango.
  for (const call of ctx.parsed.calls) {
    if (call.callee.toLowerCase() !== 'newobject') continue;
    const arg = call.args[1];
    if (!arg?.literal) continue;
    const target = indexed(arg.literal);
    if (!target) continue;
    // El rango del argumento incluye las comillas; el link va sobre el nombre.
    const range = {
      start: { line: arg.range.start.line, character: arg.range.start.character + 1 },
      end: { line: arg.range.end.line, character: arg.range.end.character - 1 },
    };
    out.push({ range, target: target.uri, tooltip: tooltip(target) });
  }

  return out.sort((a, b) => a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character);
}
