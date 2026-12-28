/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

/**
 * Supresión de diagnósticos desde el código (P3.3).
 *
 * Un comentario apaga una regla en una línea, en la siguiente o en un tramo del archivo:
 *
 * ```foxpro
 * * vfp-disable-next-line T1, L1
 * this.Metodo( lnValor )
 * lnTotal = 0                      && vfp-disable-line L1
 * * vfp-disable T1                 (desde acá)
 * * vfp-enable T1                  (hasta acá)
 * ```
 *
 * Siempre hay que nombrar la regla: no existe la supresión «de todo». Una directiva sin códigos no
 * suprime nada y se avisa con `S1`, porque lo contrario —apagar en silencio lo que todavía no existe—
 * es la forma más fácil de que una regla nueva nazca ya ignorada.
 *
 * El prefijo es el de la distribución. El núcleo entiende `vfp-` siempre; quien lo embebe puede sumar
 * el suyo (`app-`) por `HostOptions.suppressPrefixes`.
 */

import { Range as Rng, TextEdit, CodeAction, CodeActionKind, Diagnostic } from 'vscode-languageserver-types';
import type { ParseDiagnostic } from '../model';
import { scanLines, type ScannedLine } from '../text/scanner';
import type { RuleRegistry } from './rules';

/** Aviso de una directiva que no nombra ninguna regla. */
export const SUPPRESSION_MISSING_CODE = 'S1';

/** El prefijo que entiende cualquier distribución. */
export const DEFAULT_SUPPRESS_PREFIX = 'vfp';

/**
 * Lo que no se puede suprimir. `D2` es un error de compilación: el comentario se come la declaración
 * siguiente y la función desaparece del binario. Callarlo no lo arregla, lo esconde.
 */
export const NEVER_SUPPRESSED: readonly string[] = ['D2'];

type DirectiveKind = 'disable-next-line' | 'disable-line' | 'disable' | 'enable';

export interface Suppression {
  kind: DirectiveKind;
  /** Códigos canónicos, ya resueltos contra el registro. Vacío: la directiva no suprime nada. */
  codes: string[];
  line: number;
}

export interface SuppressionScan {
  directives: Suppression[];
  /** Los `S1` de las directivas que no nombran ninguna regla. */
  diagnostics: ParseDiagnostic[];
}

/** Marcador de comentario al principio del texto del comentario (`*`, `&&`, `NOTE`, `REM`). */
const COMMENT_MARK = /^\s*(?:\*!\*|\*|&&|note|rem)\s*/i;

/** Lo mínimo que tiene que aparecer en una línea para que valga la pena escanearla. */
const DIRECTIVE_HINT = /-(?:disable|enable)/i;

/** Separadores entre códigos: coma, punto y coma o espacios. */
const SEPARATORS = /[\s,;]+/;

function directiveRe(prefixes: readonly string[]): RegExp {
  const alternativas = [...new Set(prefixes)].map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  return new RegExp(`^(?:${alternativas})-(disable-next-line|disable-line|disable|enable)\\b(.*)$`, 'i');
}

/** El texto del comentario de una línea, sin su marcador, o undefined si la línea no tiene comentario. */
function commentOf(l: ScannedLine): { text: string; col: number } | undefined {
  if (l.isText || l.commentStart < 0) return undefined;
  const crudo = l.text.slice(l.commentStart);
  const marca = COMMENT_MARK.exec(crudo);
  if (!marca) return undefined;
  return { text: crudo.slice(marca[0].length), col: l.commentStart };
}

/**
 * Lee las directivas del documento. Solo mira comentarios reales —lo dice el scanner—, así que un
 * `"* vfp-disable T1"` dentro de un string o de un `TEXT…ENDTEXT` es texto y no apaga nada.
 */
export function scanSuppressions(
  lines: string[],
  prefixes: readonly string[] = [DEFAULT_SUPPRESS_PREFIX],
  rules?: RuleRegistry,
  scanned?: ScannedLine[],
): SuppressionScan {
  // Casi ningún archivo tiene directivas: mirar el texto crudo primero evita escanearlo entero por
  // cada tecla. Un `-disable` dentro de un string da un falso positivo acá, y lo descarta el scanner.
  if (!lines.some((l) => DIRECTIVE_HINT.test(l))) return { directives: [], diagnostics: [] };
  const re = directiveRe(prefixes);
  const escaneadas = scanned ?? scanLines(lines);
  const directives: Suppression[] = [];
  const diagnostics: ParseDiagnostic[] = [];
  escaneadas.forEach((l, line) => {
    const comentario = commentOf(l);
    if (!comentario) return;
    const m = re.exec(comentario.text.trim());
    if (!m) return;
    const kind = m[1].toLowerCase() as DirectiveKind;
    const codes = m[2]
      .split(SEPARATORS)
      .map((c) => c.trim())
      .filter(Boolean)
      .map((c) => rules?.get(c)?.code ?? c.toUpperCase());
    directives.push({ kind, codes, line });
    if (codes.length === 0) {
      diagnostics.push({
        code: SUPPRESSION_MISSING_CODE,
        message: 'Supresión sin código: hay que nombrar la regla que se suprime.',
        range: Rng.create(line, comentario.col, line, l.text.length),
      });
    }
  });
  return { directives, diagnostics };
}

/**
 * Decide, por línea y por código, qué está suprimido. Se arma una vez por documento y se consulta por
 * cada diagnóstico: recorrer las directivas por aviso sería cuadrático en un archivo con muchos.
 */
export class SuppressionMap {
  private readonly porLinea = new Map<number, Set<string>>();
  /** Tramos abiertos con `disable`, por código: la línea donde empiezan. */
  private readonly tramos = new Map<string, number>();
  private readonly rangos: { code: string; desde: number; hasta: number }[] = [];

  constructor(directives: readonly Suppression[], totalLines: number) {
    for (const d of directives) {
      if (d.codes.length === 0) continue;
      for (const code of d.codes) {
        if (d.kind === 'disable-line') this.marcar(d.line, code);
        else if (d.kind === 'disable-next-line') this.marcar(d.line + 1, code);
        else if (d.kind === 'disable') {
          if (!this.tramos.has(code)) this.tramos.set(code, d.line);
        } else {
          const desde = this.tramos.get(code);
          if (desde !== undefined) {
            this.rangos.push({ code, desde, hasta: d.line });
            this.tramos.delete(code);
          }
        }
      }
    }
    // Lo que quedó abierto llega al final del archivo.
    for (const [code, desde] of this.tramos) this.rangos.push({ code, desde, hasta: totalLines });
  }

  private marcar(line: number, code: string): void {
    const set = this.porLinea.get(line) ?? new Set<string>();
    set.add(code);
    this.porLinea.set(line, set);
  }

  /** Si ese código está suprimido en esa línea. `D2` nunca lo está. */
  has(line: number, code: string): boolean {
    const c = code.toUpperCase();
    if (NEVER_SUPPRESSED.includes(c)) return false;
    if (this.porLinea.get(line)?.has(c)) return true;
    return this.rangos.some((r) => r.code === c && line >= r.desde && line < r.hasta);
  }
}

/** El mapa de supresiones de un documento, con su aviso `S1` por cada directiva sin códigos. */
export function suppressionsOf(
  lines: string[],
  prefixes?: readonly string[],
  rules?: RuleRegistry,
  scanned?: ScannedLine[],
): { map: SuppressionMap; diagnostics: ParseDiagnostic[] } {
  const { directives, diagnostics } = scanSuppressions(lines, prefixes, rules, scanned);
  return { map: new SuppressionMap(directives, lines.length), diagnostics };
}

/**
 * Quick fix «Suprimir X en esta línea». Si arriba ya hay una directiva `disable-next-line`, le agrega
 * el código en lugar de escribir otra línea; si no, inserta una con la misma indentación.
 */
export function suppressFix(
  uri: string,
  diagnostic: Diagnostic,
  lines: string[],
  prefix = DEFAULT_SUPPRESS_PREFIX,
  eol = '\n',
): CodeAction | undefined {
  const code = typeof diagnostic.code === 'string' ? diagnostic.code : undefined;
  if (!code || NEVER_SUPPRESSED.includes(code.toUpperCase())) return undefined;
  const line = diagnostic.range.start.line;
  const actual = lines[line];
  if (actual === undefined) return undefined;
  const anterior = lines[line - 1];
  const re = directiveRe([prefix, DEFAULT_SUPPRESS_PREFIX]);
  const comentario = anterior === undefined ? undefined : commentOf(scanLines([anterior])[0]);
  const m = comentario ? re.exec(comentario.text.trim()) : undefined;
  let edit: TextEdit;
  if (m && m[1].toLowerCase() === 'disable-next-line') {
    // Ya hay una directiva arriba: se le suma el código, sin repetirlo.
    const yaEstan = m[2].split(SEPARATORS).map((c) => c.trim()).filter(Boolean);
    if (yaEstan.some((c) => c.toUpperCase() === code.toUpperCase())) return undefined;
    edit = TextEdit.insert({ line: line - 1, character: anterior!.length }, `, ${code}`);
  } else {
    const sangria = actual.slice(0, actual.length - actual.trimStart().length);
    edit = TextEdit.insert({ line, character: 0 }, `${sangria}* ${prefix}-disable-next-line ${code}${eol}`);
  }
  return {
    title: `Suprimir ${code} en esta línea`,
    kind: CodeActionKind.QuickFix,
    diagnostics: [diagnostic],
    edit: { changes: { [uri]: [edit] } },
  };
}
