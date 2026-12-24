/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

import { MemberDecl, ParseDiagnostic, ParsedFile, Pos } from '../model';
import type { HostApi } from '../plugin';
import { isKeyword, memberLocals, splitTopLevel } from '../parser/prgParser';
import { splitLines } from '../text/encoding';
import { scanLines } from '../text/scanner';
import { LogicalLine, logicalLineAt, toPosition } from '../text/logicalLines';
import { readOnlyReason } from './rename';

/** Código del diagnóstico (para filtrarlo o desactivarlo). */
export const UNDECLARED_VARIABLE = 'L1';

/** Datos del quick fix: dónde se agrega la declaración que falta. */
export interface AddLocalData {
  kind: 'addLocal';
  name: string;
  /** El método ya tiene un `local`: se agrega `, nombre` en esta posición. */
  append?: Pos;
  /** No lo tiene: se inserta una línea `local nombre` antes de `line`, con esta sangría. */
  insert?: { line: number; indent: string };
}

/**
 * Nombre de la convención de VFP: alcance (`l` local, `t` parámetro) + letra de tipo + un corte
 * (mayúscula, `_`, dígito o fin). El corte es lo que separa `lnTotal` y `tcModo` de `total` o
 * `theValue`, que empiezan con las mismas dos letras. Un nombre todo en minúscula (`lntotal`) no se
 * analiza: se prefiere perder un aviso antes que inventar uno.
 */
const SCOPE_TYPE_RE = /^[lt][acdfghilmnoqtuvwxy](?:[A-Z_0-9]|$)/;

const FIRST_WORD_RE = /^\s*([A-Za-z_]\w*)/;
/** Lado izquierdo de una asignación: `lcX`, `m.lcX`, `laX[1]`. `this.x`, `.x` y `obj.x` no entran. */
const ASSIGN_RE = /^\s*(?:m\.)?([A-Za-z_]\w*)(?:\s*\[[^\]]*\])?\s*=(?!=)/d;
/** Variable de control de un `for`. */
const FOR_RE = /^\s*for\s+(?:m\.)?([A-Za-z_]\w*)\s*=(?!=)/di;
/** Nombre suelto, con `m.` y subíndice opcionales (objetivos de `store … to`). */
const TARGET_RE = /^(?:m\.)?([A-Za-z_]\w*)(?:\s*\[[^\]]*\])?$/;
/** Nombres de un `dimension` / `declare`: los que llevan subíndice. */
const DIM_NAMES_RE = /([A-Za-z_]\w*)\s*[([]/g;

const DECLARACIONES = ['local', 'public', 'private', 'lparameters', 'parameters', 'dimension', 'declare'];

function esCodigo(m: MemberDecl): boolean {
  return m.kind === 'method' || m.kind === 'procedure' || m.kind === 'function';
}

function sangria(linea: string | undefined): string {
  return /^[ \t]*/.exec(linea ?? '')![0];
}

/** Profundidad de paréntesis y corchetes antes de `idx` (el texto viene enmascarado). */
function depthAt(masked: string, idx: number): number {
  let d = 0;
  for (let i = 0; i < idx; i++) {
    const c = masked[i];
    if (c === '(' || c === '[') d++;
    else if (c === ')' || c === ']') d--;
  }
  return d;
}

/** Objetivos de un `store … to a, b`: lo que viene después del `to` de nivel cero. */
function storeTargets(ll: LogicalLine): { name: string; start: number; end: number }[] {
  const masked = ll.masked;
  const re = /\bto\b/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked))) {
    if (depthAt(masked, m.index) !== 0) continue;
    const out: { name: string; start: number; end: number }[] = [];
    for (const part of splitTopLevel(masked, m.index + 2, masked.length)) {
      const raw = masked.substring(part.start, part.end);
      const texto = raw.trim();
      const t = TARGET_RE.exec(texto);
      if (!t) continue;
      const start = part.start + raw.indexOf(texto) + texto.indexOf(t[1]);
      out.push({ name: t[1], start, end: start + t[1].length });
    }
    return out;
  }
  return [];
}

/** Variables a las que la línea asigna, con su posición en la línea lógica. */
function asignaciones(ll: LogicalLine): { name: string; start: number; end: number }[] {
  const masked = ll.masked;
  const f = FOR_RE.exec(masked) as (RegExpExecArray & { indices: [number, number][] }) | null;
  if (f) return [{ name: f[1], start: f.indices[1][0], end: f.indices[1][1] }];
  const palabra = FIRST_WORD_RE.exec(masked);
  if (palabra && isKeyword(palabra[1], 'store')) return storeTargets(ll);
  const a = ASSIGN_RE.exec(masked) as (RegExpExecArray & { indices: [number, number][] }) | null;
  return a ? [{ name: a[1], start: a.indices[1][0], end: a.indices[1][1] }] : [];
}

function checkMember(member: MemberDecl, lines: string[], scanned: ReturnType<typeof scanLines>, out: ParseDiagnostic[]): void {
  const declaradas = new Set<string>();
  for (const p of member.params) declaradas.add(p.name.toLowerCase());
  for (const v of member.locals ?? memberLocals(lines, member)) declaradas.add(v.name.toLowerCase());

  const cuerpo: LogicalLine[] = [];
  const hasta = Math.min(member.range.end.line, scanned.length - 1);
  for (let line = member.range.start.line; line <= hasta; line++) {
    const ll = logicalLineAt(scanned, line);
    if (!ll) continue;
    line = ll.endLine;
    cuerpo.push(ll);
  }
  // La primera línea lógica es la declaración del método (`function … ( … )`), no es cuerpo.
  const sentencias = cuerpo.slice(1);
  if (!sentencias.length) return;

  // Primera pasada: lo que el cuerpo declara y dónde se puede agregar una declaración.
  let primerLocal: LogicalLine | undefined;
  let lparam: LogicalLine | undefined;
  const esDeclaracion = sentencias.map((ll) => {
    const palabra = FIRST_WORD_RE.exec(ll.masked)?.[1];
    const clave = palabra && DECLARACIONES.find((k) => isKeyword(palabra, k));
    if (!clave) return false;
    if (clave === 'local' && !primerLocal) primerLocal = ll;
    if (clave === 'lparameters' || clave === 'parameters') lparam = ll;
    if (clave === 'dimension' || clave === 'declare') {
      // El parser registra `dimension` como propiedad de la clase, no como local del método.
      DIM_NAMES_RE.lastIndex = 0;
      let d: RegExpExecArray | null;
      while ((d = DIM_NAMES_RE.exec(ll.masked))) declaradas.add(d[1].toLowerCase());
    }
    return true;
  });

  const donde = (): Pick<AddLocalData, 'append' | 'insert'> => {
    if (primerLocal) return { append: toPosition(primerLocal, primerLocal.code.trimEnd().length) };
    const ancla = lparam ? sentencias[sentencias.indexOf(lparam) + 1] : sentencias[0];
    if (lparam && !ancla) return { insert: { line: lparam.endLine + 1, indent: sangria(lines[lparam.startLine]) } };
    return { insert: { line: ancla.startLine, indent: sangria(lines[ancla.startLine]) } };
  };

  // Segunda pasada: las asignaciones. Solo el primer aviso por nombre: el quick fix los arregla todos.
  const avisadas = new Set<string>();
  sentencias.forEach((ll, i) => {
    if (esDeclaracion[i] || ll.masked.includes('&')) return;
    for (const a of asignaciones(ll)) {
      const lower = a.name.toLowerCase();
      if (declaradas.has(lower) || avisadas.has(lower) || !SCOPE_TYPE_RE.test(a.name)) continue;
      avisadas.add(lower);
      out.push({
        range: { start: toPosition(ll, a.start), end: toPosition(ll, a.end) },
        // Información, no advertencia: en VFP la asignación es válida y crea la variable. Lo que se
        // señala es el riesgo (un nombre mal escrito, una variable que se escapa), no un error.
        severity: 'info',
        code: UNDECLARED_VARIABLE,
        message: `Variable no declarada: ${a.name} no está en local, lparameters ni parameters del método.`,
        data: { kind: 'addLocal', name: a.name, ...donde() } satisfies AddLocalData,
      });
    }
  });
}

/**
 * **L1**: un método asigna a una variable que no declaró. En VFP eso no es un error —la variable se
 * crea con alcance `private` y vive hasta que el método termina—, y por eso un nombre mal escrito no
 * falla: crea otra variable. Solo se miran los métodos y procedimientos (el cuerpo suelto de un `.prg`
 * no), solo los nombres con la convención de VFP (`lcX`, `tnY`) y nunca una línea con macro (`&`).
 */
export function undeclaredVariableDiagnostics(uri: string, text: string, parsed: ParsedFile, api: HostApi): ParseDiagnostic[] {
  const out: ParseDiagnostic[] = [];
  // Un archivo que nadie edita a mano (generado, stub, clase VCX) no se analiza: el aviso no tendría
  // a quién avisarle. Quién lo sabe es el plugin; el núcleo solo pregunta.
  if (readOnlyReason(uri, api)) return out;
  const lines = splitLines(text);
  const scanned = scanLines(lines);
  for (const c of parsed.classes) for (const m of c.members) if (esCodigo(m)) checkMember(m, lines, scanned, out);
  for (const m of parsed.procedures) if (esCodigo(m)) checkMember(m, lines, scanned, out);
  return out;
}
