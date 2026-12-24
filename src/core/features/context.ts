/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

import type { LayerInfo, FileEntry, SymbolIndex } from '../index/symbolIndex';
import type { LogicalLine } from '../text/logicalLines';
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
