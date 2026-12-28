/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

/**
 * **L2**: una variable declarada en un `local` que el método nunca usa (P3.4).
 *
 * Va como `hint` con el tag `Unnecessary`, así que VS Code la muestra atenuada en vez de sumar una
 * entrada al panel de problemas. No es un error: es código que sobró de un cambio anterior.
 *
 * **Los parámetros no se marcan.** La firma de un método puede venir de un override: que este no use
 * `tcModo` no significa que sobre, significa que esta implementación no lo necesita.
 *
 * **Un método con macros no se analiza.** `&lcVariable` y `evaluate("...")` arman el nombre en tiempo
 * de ejecución, así que no se puede saber qué se usa leyendo el texto. Antes que inventar un aviso, se
 * pierde el aviso.
 */

import { DiagnosticTag, TextEdit, CodeAction, CodeActionKind, type Diagnostic } from 'vscode-languageserver-types';
import { MemberDecl, ParseDiagnostic, ParsedFile, Rng } from '../model';
import type { HostApi } from '../plugin';
import { memberLocals } from '../parser/prgParser';
import { splitLines } from '../text/encoding';
import { scanLines, type ScannedLine } from '../text/scanner';
import { logicalLineAt } from '../text/logicalLines';
import { readOnlyReason } from './rename';

/** Código del diagnóstico. */
export const UNUSED_LOCAL = 'L2';

/** Datos del quick fix: qué nombre sacar y de qué declaración. */
export interface RemoveLocalData {
  kind: 'removeLocal';
  name: string;
  /** La línea del `local`, entera: el fix la reescribe sin el nombre, o la borra si queda vacía. */
  line: number;
}

/** `evaluate(` y la macro `&`: el método arma nombres en tiempo de ejecución. */
const DYNAMIC_RE = /&|\bevaluate\s*\(/i;

function esCodigo(m: MemberDecl): boolean {
  return m.kind === 'method' || m.kind === 'procedure' || m.kind === 'function';
}

function checkMember(member: MemberDecl, lines: string[], scanned: ScannedLine[], out: ParseDiagnostic[]): void {
  const locales = (member.locals ?? memberLocals(lines, member)).filter((v) => v.kind === 'local');
  if (!locales.length) return;

  const hasta = Math.min(member.range.end.line, scanned.length - 1);
  // Las líneas de código del método, sin comentarios ni strings: ahí se buscan los usos.
  const cuerpo: { line: number; masked: string }[] = [];
  for (let line = member.range.start.line; line <= hasta; line++) {
    const s = scanned[line];
    if (!s || s.isComment || s.isText || !s.masked) continue;
    if (DYNAMIC_RE.test(s.masked)) return;
    cuerpo.push({ line, masked: s.masked });
  }

  for (const v of locales) {
    // La propia declaración no cuenta como uso: se saltea su línea lógica.
    const decl = logicalLineAt(scanned, v.line);
    const desde = decl?.startLine ?? v.line;
    const hastaDecl = decl?.endLine ?? v.line;
    const re = new RegExp(`\\b${v.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    const usada = cuerpo.some((l) => (l.line < desde || l.line > hastaDecl) && re.test(l.masked));
    if (usada) continue;
    out.push({
      code: UNUSED_LOCAL,
      message: `Variable sin usar: ${v.name} se declara y no se usa en el método.`,
      range: v.range,
      tags: [DiagnosticTag.Unnecessary],
      data: { kind: 'removeLocal', name: v.name, line: v.line } satisfies RemoveLocalData,
    });
  }
}

/** Las locales declaradas y no usadas del archivo. */
export function unusedLocalDiagnostics(uri: string, text: string, parsed: ParsedFile, api: HostApi): ParseDiagnostic[] {
  const out: ParseDiagnostic[] = [];
  // Igual que L1: lo que nadie edita a mano no se analiza, el aviso no tendría a quién avisarle.
  if (readOnlyReason(uri, api)) return out;
  const lines = splitLines(text);
  const scanned = scanLines(lines);
  for (const c of parsed.classes) for (const m of c.members) if (esCodigo(m)) checkMember(m, lines, scanned, out);
  for (const m of parsed.procedures) if (esCodigo(m)) checkMember(m, lines, scanned, out);
  return out;
}

/** El `local` sin ese nombre, o undefined si la línea quedaría vacía (hay que borrarla entera). */
function sinElNombre(linea: string, name: string): string | undefined {
  const re = new RegExp(`^(\\s*(?:local|private|public)\\s+)(.*)$`, 'i');
  const m = re.exec(linea);
  if (!m) return undefined;
  const resto = m[2].split(',').map((p) => p.trim()).filter(Boolean);
  // Un nombre puede venir con tipo (`lcX as String`) o con dimensión (`laX[3]`).
  const quedan = resto.filter((p) => !new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(p));
  if (quedan.length === resto.length) return undefined;
  return quedan.length ? `${m[1]}${quedan.join(', ')}` : undefined;
}

/** Quick fix «Quitar `lnX` del local». */
export function removeLocalFix(uri: string, diagnostic: Diagnostic, lines: string[]): CodeAction | undefined {
  const data = diagnostic.data as RemoveLocalData | undefined;
  if (data?.kind !== 'removeLocal') return undefined;
  const linea = lines[data.line];
  if (linea === undefined) return undefined;
  const nueva = sinElNombre(linea, data.name);
  const rango: Rng =
    nueva === undefined
      ? { start: { line: data.line, character: 0 }, end: { line: data.line + 1, character: 0 } }
      : { start: { line: data.line, character: 0 }, end: { line: data.line, character: linea.length } };
  // Si era el único nombre, se va la línea entera; si no, se reescribe sin él.
  if (nueva === undefined && lines[data.line + 1] === undefined) {
    rango.end = { line: data.line, character: linea.length };
  }
  return {
    title: `Quitar ${data.name} del local`,
    kind: CodeActionKind.QuickFix,
    diagnostics: [diagnostic],
    edit: { changes: { [uri]: [TextEdit.replace(rango, nueva ?? '')] } },
  };
}
