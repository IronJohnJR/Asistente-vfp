/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

import { CodeAction, CodeActionKind, Diagnostic, TextEdit } from 'vscode-languageserver-types';
import type { MemberDecl, ParseDiagnostic, ParsedFile, Rng } from '../model';
import type { FileEntry, SymbolIndex } from '../index/symbolIndex';
import { splitLines } from '../text/encoding';
import type { CursorContext } from './resolve';
import { addParamRows, fullLinesRange, generateNote, leadingWhitespace, prependCategory } from './noteEditor';
import { symbolName } from './diagnostics';

/** Métodos del ciclo de vida de VFP y los `_Access`/`_Assign`: no se les pide `NOTE`. */
const IGNORED_FOR_N6 = /^(init|destroy|error|load|unload|_access|_assign)$|_(access|assign)$/i;

export interface NoteSettings {
  /** Categorías válidas al principio del `NOTE`. Vacío: no se exige ninguna en particular. */
  categories: string[];
  /** N1: exigir que el `NOTE` empiece con una categoría de la lista. */
  requireCategory: boolean;
  /** N5: avisar cuando el `NOTE` tiene caracteres fuera de ASCII. */
  checkAscii: boolean;
  /** N6: pedir `NOTE` en los métodos públicos de una clase que tiene descendientes. */
  requireOnPublicMethods: boolean;
}

function lineRange(lines: string[], line: number): Rng {
  const text = lines[line] ?? '';
  return { start: { line, character: text.length - text.trimStart().length }, end: { line, character: text.length } };
}

/**
 * Reglas de la convención `NOTE`, el docstring de VFP:
 * N0 `[Obsoleto]`, N1 categoría, N2 parámetros contra la firma, N3 `Retorna:` contra el tipo de
 * retorno, N5 ASCII y N6 método público sin documentar. N4 (un `NOTE` dentro del cuerpo) se
 * reclasifica aparte, porque nace como un D1 del parser.
 */
export function noteDiagnostics(file: FileEntry, lines: string[], s: NoteSettings, index: SymbolIndex): ParseDiagnostic[] {
  const out: ParseDiagnostic[] = [];
  const parsed = file.parsed;
  const categories = s.categories.map((c) => c.toLowerCase());

  const documented: { decl: MemberDecl | undefined; doc: NonNullable<MemberDecl['doc']> }[] = [];
  for (const c of parsed.classes) {
    if (c.doc?.source === 'note') documented.push({ decl: undefined, doc: c.doc });
    for (const m of c.members) if (m.doc?.source === 'note') documented.push({ decl: m, doc: m.doc });
  }
  for (const p of parsed.procedures) if (p.doc?.source === 'note') documented.push({ decl: p, doc: p.doc });

  for (const { decl, doc } of documented) {
    if (!doc.range) continue;
    const first = doc.range.start.line;
    if (s.requireCategory && (!doc.category || !categories.includes(doc.category.toLowerCase()))) {
      out.push({
        code: 'N1',
        severity: 'warning',
        message: doc.category
          ? `Categoría de NOTE desconocida: [${doc.category}] no es una de las válidas (${s.categories.join(', ')}).`
          : `Falta la categoría del NOTE: tiene que empezar con una de ${s.categories.map((c) => `[${c}]`).join(' ')}.`,
        range: lineRange(lines, first),
        data: { kind: 'noteCategory', line: first },
      });
    }
    if (doc.deprecated && decl) {
      out.push({
        code: 'N0',
        severity: 'hint',
        message: `Obsoleto: el NOTE de ${symbolName(decl)} lo marca como [Obsoleto].`,
        range: decl.nameRange,
        tags: [2],
      });
    }
    if (!decl || (decl.kind !== 'method' && decl.kind !== 'procedure' && decl.kind !== 'function')) continue;
    const sig = decl.params.map((p) => p.name.toLowerCase());
    const documentedParams = doc.params.map((p) => p.name.toLowerCase());
    const missing = decl.params.filter((p) => !documentedParams.includes(p.name.toLowerCase())).map((p) => p.name);
    const extra = doc.params.filter((p) => !sig.includes(p.name.toLowerCase())).map((p) => p.name);
    if (missing.length) {
      out.push({
        code: 'N2',
        severity: 'warning',
        message: `Parámetros sin documentar: "Parametros:" del NOTE de ${symbolName(decl)} no nombra ${missing.join(', ')}.`,
        range: lineRange(lines, first),
        data: { kind: 'noteAddParams', start: first, end: doc.range.end.line, names: missing },
      });
    }
    if (extra.length) {
      out.push({
        code: 'N2',
        severity: 'warning',
        message: `Parámetros que no están en la firma: "Parametros:" del NOTE de ${symbolName(decl)} nombra ${extra.join(', ')}.`,
        range: lineRange(lines, first),
      });
    }
    const ret = decl.returnType?.toLowerCase();
    if (ret === 'void' && doc.returns) {
      out.push({
        code: 'N3',
        severity: 'info',
        message: `"Retorna:" de más: ${symbolName(decl)} está declarado "as Void".`,
        range: lineRange(lines, first),
      });
    } else if (ret && ret !== 'void' && !doc.returns) {
      out.push({
        code: 'N3',
        severity: 'info',
        message: `Retorno sin documentar: ${symbolName(decl)} devuelve ${decl.returnType} y el NOTE no tiene "Retorna:".`,
        range: lineRange(lines, first),
      });
    }
  }

  if (s.checkAscii) {
    for (const n of parsed.notes) {
      if (!n.nonAscii) continue;
      out.push({
        code: 'N5',
        severity: 'info',
        message: 'Caracteres fuera de ASCII: la convención pide que el NOTE sea ASCII puro.',
        range: lineRange(lines, n.range.start.line),
      });
    }
  }

  if (s.requireOnPublicMethods) {
    for (const c of parsed.classes) {
      if (!index.descendants(c.name, false).length) continue;
      for (const m of c.members) {
        if (m.kind !== 'method' || m.visibility !== 'public' || m.doc?.source === 'note' || IGNORED_FOR_N6.test(m.name)) continue;
        out.push({
          code: 'N6',
          severity: 'info',
          message: `Método público sin NOTE: ${c.name}.${m.name} es público en una clase con descendientes.`,
          range: m.nameRange,
          data: { kind: 'generateNote', line: m.range.start.line },
        });
      }
    }
  }
  return out;
}

/** N4: el `NOTE` dentro del cuerpo reemplaza al D1 genérico de esa línea. */
export function reclassifyNoteDiagnostics(diags: ParseDiagnostic[], parsed: ParsedFile): ParseDiagnostic[] {
  const inside = new Set(parsed.notes.filter((n) => n.insideBody).map((n) => n.range.start.line));
  return diags.map((d) =>
    d.code === 'D1' && inside.has(d.range.start.line)
      ? { ...d, code: 'N4', message: 'NOTE dentro del cuerpo de una función: el NOTE documenta declaraciones, y dentro del cuerpo van && o *!*.' }
      : d,
  );
}

/** Quick fixes de `NOTE`: poner la categoría, agregar los parámetros que faltan, generarlo desde la firma. */
export function noteCodeActions(uri: string, diagnostics: Diagnostic[], range: Rng, text: string, ctx: CursorContext | undefined, s: NoteSettings): CodeAction[] {
  const actions: CodeAction[] = [];
  const lines = splitLines(text);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  for (const d of diagnostics) {
    const data = d.data as { kind?: string; line?: number; start?: number; end?: number; names?: string[] } | undefined;
    if (data?.kind === 'noteCategory' && data.line !== undefined) {
      const line = lines[data.line];
      for (const cat of s.categories) {
        actions.push({
          title: `NOTE: usar categoría [${cat}]`,
          kind: CodeActionKind.QuickFix,
          diagnostics: [d],
          edit: { changes: { [uri]: [TextEdit.replace(fullLinesRange(data.line, data.line, line.length), prependCategory(line, cat))] } },
        });
      }
    }
    if (data?.kind === 'noteAddParams' && data.start !== undefined && data.end !== undefined && data.names) {
      const block = lines.slice(data.start, data.end + 1);
      actions.push({
        title: `NOTE: agregar ${data.names.join(', ')} a Parametros`,
        kind: CodeActionKind.QuickFix,
        diagnostics: [d],
        isPreferred: true,
        edit: {
          changes: { [uri]: [TextEdit.replace(fullLinesRange(data.start, data.end, lines[data.end].length), addParamRows(block, data.names).join(eol))] },
        },
      });
    }
  }
  // "Generar NOTE desde la firma" sobre una declaración sin NOTE.
  if (!ctx) return actions;
  const line = range.start.line;
  const all = [...ctx.parsed.classes.flatMap((c) => c.members), ...ctx.parsed.procedures];
  const m = all.find(
    (mm) => (mm.kind === 'method' || mm.kind === 'procedure' || mm.kind === 'function') && mm.range.start.line === line && mm.doc?.source !== 'note',
  );
  if (!m) return actions;
  // El NOTE va antes de las etiquetas *-- @tag que preceden a la función.
  let at = line;
  while (at > 0 && /^\s*\*--\s*@/.test(lines[at - 1])) at--;
  const note = generateNote(m, leadingWhitespace(lines[line]), s.categories[0] ?? 'Categoria');
  actions.push({
    title: `Generar NOTE desde la firma de ${m.name}`,
    kind: CodeActionKind.RefactorRewrite,
    diagnostics: diagnostics.filter((d) => d.code === 'N6'),
    edit: { changes: { [uri]: [TextEdit.insert({ line: at, character: 0 }, note.join(eol) + eol)] } },
  });
  return actions;
}
