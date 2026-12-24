/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

import { ClassDecl, MemberDecl, Rng } from '../model';
import { memberLocals } from '../parser/prgParser';
import { LogicalLine, logicalLineAt, toOffset } from '../text/logicalLines';
import type { SymbolIndex } from '../index/symbolIndex';
import type { CursorContext, Resolver } from './resolve';

/**
 * E2.3: semantic tokens. Se pintan encima de la gramática TextMate, que sigue funcionando sola:
 * acá solo se emite lo que el índice resuelve **con certeza**. Un miembro resuelto por heurística
 * (receptor de tipo desconocido) no se colorea, para que el color no afirme algo que no se sabe.
 */

/** Tipos estándar de VS Code, para que los temas los coloreen sin configuración. */
export const SEMANTIC_TOKEN_TYPES = ['class', 'method', 'property', 'variable', 'parameter', 'function'] as const;
export const SEMANTIC_TOKEN_MODIFIERS = ['declaration', 'readonly', 'deprecated', 'defaultLibrary'] as const;

export type SemanticTokenType = (typeof SEMANTIC_TOKEN_TYPES)[number];
export type SemanticTokenModifier = (typeof SEMANTIC_TOKEN_MODIFIERS)[number];

/** Token absoluto, antes de codificarlo en el formato del protocolo. */
export interface SemToken {
  line: number;
  char: number;
  length: number;
  type: SemanticTokenType;
  modifiers: SemanticTokenModifier[];
}

const IDENT_RE = /[A-Za-z_]\w*/g;

/**
 * Palabras de control y cláusulas de VFP: no se resuelven ni se colorean (las pinta la gramática).
 * Saltearlas evita miles de resoluciones inútiles en archivos grandes.
 */
const SKIP = new Set(
  (
    'if else endif then do case endcase otherwise while enddo for each endfor next loop exit scan endscan ' +
    'with endwith try catch finally endtry throw text endtext define class enddefine function procedure ' +
    'endfunc endproc return local public private hidden protected lparameters parameters as of in to and or ' +
    'not set select from where order group by into like between null true false this thisform thisformset m ' +
    'dimension declare release store nodefault olepublic'
  ).split(' '),
);

/** Variables de sistema de VFP: siempre `defaultLibrary`. Las del framework las detecta el resolver. */
const SYSTEM_VARS = new Set(['_screen', '_vfp', '_throttle', '_cliptext', '_tally', '_alignment', '_pageno']);

const DEFINE_RE = /^\s*#\s*define\s+([A-Za-z_]\w*)/i;


interface Decl {
  type: SemanticTokenType;
  modifiers: SemanticTokenModifier[];
}

function key(line: number, char: number): string {
  return `${line}:${char}`;
}

function memberTokenType(kind: MemberDecl['kind']): SemanticTokenType {
  if (kind === 'property' || kind === 'object') return 'property';
  if (kind === 'method') return 'method';
  return 'function';
}

/**
 * Declaraciones del propio archivo, por posición. Se emiten sin pasar por el resolver: el parser ya
 * sabe qué son, y así la definición queda marcada con `declaration` aunque nada la referencie.
 */
function declarations(ctx: CursorContext): Map<string, Decl> {
  const out = new Map<string, Decl>();
  const put = (r: Rng, type: SemanticTokenType, modifiers: SemanticTokenModifier[]) => {
    out.set(key(r.start.line, r.start.character), { type, modifiers });
  };
  const memberDecl = (m: MemberDecl) => {
    const mods: SemanticTokenModifier[] = ['declaration'];
    if (m.doc?.deprecated) mods.push('deprecated');
    put(m.nameRange, memberTokenType(m.kind), mods);
  };
  for (const c of ctx.parsed.classes) {
    const mods: SemanticTokenModifier[] = ['declaration'];
    if (c.doc?.deprecated) mods.push('deprecated');
    put(c.nameRange, 'class', mods);
    if (c.parentRange) put(c.parentRange, 'class', []);
    for (const m of c.members) memberDecl(m);
  }
  for (const p of ctx.parsed.procedures) memberDecl(p);
  // Constantes `#define`: el parser no las modela, se leen de las líneas.
  for (let line = 0; line < ctx.lines.length; line++) {
    const m = DEFINE_RE.exec(ctx.lines[line]);
    if (m) out.set(key(line, ctx.lines[line].indexOf(m[1], m[0].length - m[1].length)), { type: 'variable', modifiers: ['declaration', 'readonly'] });
  }
  return out;
}

/** Constantes `#define` del archivo, para marcar sus usos como `readonly`. */
function constants(ctx: CursorContext): Set<string> {
  const out = new Set<string>();
  for (const line of ctx.lines) {
    const m = DEFINE_RE.exec(line);
    if (m) out.add(m[1].toLowerCase());
  }
  return out;
}

/**
 * Tokens del documento, o solo de `range` (`textDocument/semanticTokens/range`, lo visible).
 * El `ctx` se construye una sola vez y se reusa: por cada identificador solo se recalculan la línea
 * lógica, la clase y el método que lo contienen, todo cacheado por línea.
 */
export function semanticTokens(ctx: CursorContext, resolver: Resolver, range?: Rng): SemToken[] {
  const decls = declarations(ctx);
  const consts = constants(ctx);
  const from = Math.max(0, range?.start.line ?? 0);
  const to = Math.min(ctx.lines.length - 1, range?.end.line ?? ctx.lines.length - 1);

  const llCache = new Map<number, LogicalLine | undefined>();
  const ll = (line: number): LogicalLine | undefined => {
    if (llCache.has(line)) return llCache.get(line);
    const v = logicalLineAt(ctx.scanned, line);
    llCache.set(line, v);
    return v;
  };
  const clsCache = new Map<number, ClassDecl | undefined>();
  const clsAt = (line: number): ClassDecl | undefined => {
    if (clsCache.has(line)) return clsCache.get(line);
    const v = ctx.parsed.classes.find((c) => c.range.start.line <= line && line <= c.range.end.line);
    clsCache.set(line, v);
    return v;
  };
  const localsCache = new Map<MemberDecl, MemberDecl>();
  const memberAt = (line: number): MemberDecl | undefined => {
    const cls = clsAt(line);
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

  const out: SemToken[] = [];
  for (let line = from; line <= to; line++) {
    const s = ctx.scanned[line];
    if (!s || s.isComment || s.isText) continue;
    const text = ctx.lines[line] ?? '';
    const limit = s.commentStart >= 0 ? s.commentStart : text.length;

    // Literales que nombran una clase: `createobject("X")` y, vía los `stringResolvers` del plugin,
    // las fábricas del framework. Se colorea el contenido, sin las comillas.
    for (const str of s.strings) {
      if (str.start >= limit) break;
      const token = classifyLiteral(line, str.start, ctx, resolver, ll, clsAt, memberAt);
      if (token) out.push(token);
    }

    IDENT_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = IDENT_RE.exec(text))) {
      if (m.index >= limit) break;
      const char = m.index;
      const word = m[0];
      if (s.strings.some((st) => char >= st.start && char < st.end)) continue;

      const declared = decls.get(key(line, char));
      if (declared) {
        out.push({ line, char, length: word.length, type: declared.type, modifiers: declared.modifiers });
        continue;
      }
      const lower = word.toLowerCase();
      if (SKIP.has(lower)) continue;
      // Resolver cuesta ~75 µs: en un generado con miles de identificadores por pantalla eso no
      // entra en el presupuesto. Se descarta antes lo que no puede dar token: un nombre que el
      // índice no conoce, que no es local, parámetro ni constante, y que no es receptor de una
      // cadena (`x.`, el caso de las globales que resuelve el plugin).
      if (!worthResolving(lower, text[char + word.length] === '.', resolver.index, memberAt(line), consts)) continue;

      const token = classify(word, line, char, ctx, resolver, ll, clsAt, memberAt, consts);
      if (token) out.push({ line, char, length: word.length, ...token });
    }
  }
  return out;
}

/** Descarte barato previo a `classify`: evita resolver lo que no puede terminar en un token. */
function worthResolving(
  lower: string,
  receptor: boolean,
  index: SymbolIndex,
  member: MemberDecl | undefined,
  consts: Set<string>,
): boolean {
  if (receptor || consts.has(lower)) return true;
  if (member) {
    if (member.params.some((p) => p.name.toLowerCase() === lower)) return true;
    if (member.locals?.some((l) => l.name.toLowerCase() === lower)) return true;
  }
  return index.knowsName(lower);
}

/**
 * Un string literal: solo se colorea si nombra una clase que el índice encuentra. Un literal que no
 * resuelve a nada es un string común y lo pinta la gramática.
 */
function classifyLiteral(
  line: number,
  strStart: number,
  ctx: CursorContext,
  resolver: Resolver,
  ll: (line: number) => LogicalLine | undefined,
  clsAt: (line: number) => ClassDecl | undefined,
  memberAt: (line: number) => MemberDecl | undefined,
): SemToken | undefined {
  const at = contextAt(line, strStart + 1, ctx, ll, clsAt, memberAt);
  if (!at) return undefined;
  const target = resolver.resolveAt(at);
  if (!target || target.heuristic || target.kind !== 'class' || !target.classes?.length) return undefined;
  const { start, end } = target.range;
  if (start.line !== end.line || end.character <= start.character) return undefined;
  return { line: start.line, char: start.character, length: end.character - start.character, type: 'class', modifiers: [] };
}

/** Contexto del núcleo reposicionado sobre (line, char), con la clase y el método que lo contienen. */
function contextAt(
  line: number,
  char: number,
  ctx: CursorContext,
  ll: (line: number) => LogicalLine | undefined,
  clsAt: (line: number) => ClassDecl | undefined,
  memberAt: (line: number) => MemberDecl | undefined,
): CursorContext | undefined {
  const logical = ll(line);
  if (!logical) return undefined;
  const at: CursorContext = {
    ...ctx,
    position: { line, character: char },
    ll: logical,
    offset: toOffset(logical, line, char),
    cls: ctx.cls,
    member: memberAt(line),
  };
  const clsDecl = clsAt(line);
  if (clsDecl && (!at.cls || at.cls.decl.name !== clsDecl.name)) {
    at.cls = { decl: clsDecl, layer: ctx.cls?.layer ?? { id: 'local', label: 'local', priority: 0, role: 'source' } };
  }
  return at;
}

/** Un identificador suelto: se resuelve y se traduce a tipo de token, o se deja sin colorear. */
function classify(
  word: string,
  line: number,
  char: number,
  ctx: CursorContext,
  resolver: Resolver,
  ll: (line: number) => LogicalLine | undefined,
  clsAt: (line: number) => ClassDecl | undefined,
  memberAt: (line: number) => MemberDecl | undefined,
  consts: Set<string>,
): { type: SemanticTokenType; modifiers: SemanticTokenModifier[] } | undefined {
  const lower = word.toLowerCase();
  if (SYSTEM_VARS.has(lower)) return { type: 'variable', modifiers: ['defaultLibrary'] };

  const at = contextAt(line, char, ctx, ll, clsAt, memberAt);
  if (!at) return undefined;

  const target = resolver.resolveAt(at);
  // Sin certeza no se colorea: un color afirma algo, y la heurística no afirma nada.
  if (!target || target.heuristic || target.kind === 'none' || target.kind === 'file') return undefined;

  const modifiers: SemanticTokenModifier[] = [];
  if (consts.has(lower)) modifiers.push('readonly');

  switch (target.kind) {
    case 'class':
      return { type: 'class', modifiers };
    case 'procedure': {
      if (target.members?.[0]?.decl.doc?.deprecated) modifiers.push('deprecated');
      return { type: 'function', modifiers };
    }
    case 'member': {
      const decl = target.members?.[0]?.decl;
      if (!decl) return undefined;
      if (decl.doc?.deprecated) modifiers.push('deprecated');
      return { type: memberTokenType(decl.kind), modifiers };
    }
    case 'variable': {
      if (target.variable) {
        return { type: target.variable.kind === 'parameter' ? 'parameter' : 'variable', modifiers };
      }
      // Sin declaración local pero con tipo conocido: es una global del framework (`go*`), que el
      // plugin resolvió. El núcleo no conoce esos nombres: los deduce de que alguien les dio tipo.
      if (target.receiverType && !target.receiverType.heuristic) {
        modifiers.push('defaultLibrary');
        return { type: 'variable', modifiers };
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

/** Codifica al formato del protocolo: 5 enteros por token, con línea y columna relativas. */
export function encodeTokens(tokens: SemToken[]): number[] {
  const sorted = [...tokens].sort((a, b) => a.line - b.line || a.char - b.char);
  const types = SEMANTIC_TOKEN_TYPES as readonly string[];
  const mods = SEMANTIC_TOKEN_MODIFIERS as readonly string[];
  const data: number[] = [];
  let lastLine = 0;
  let lastChar = 0;
  for (const t of sorted) {
    const typeIndex = types.indexOf(t.type);
    if (typeIndex < 0) continue;
    let bits = 0;
    for (const m of t.modifiers) {
      const i = mods.indexOf(m);
      if (i >= 0) bits |= 1 << i;
    }
    const deltaLine = t.line - lastLine;
    data.push(deltaLine, deltaLine === 0 ? t.char - lastChar : t.char, t.length, typeIndex, bits);
    lastLine = t.line;
    lastChar = t.char;
  }
  return data;
}

/**
 * Diferencia entre dos resultados codificados, para `semanticTokens/full/delta`: un solo tramo que
 * cubre lo que cambió, saltando el prefijo y el sufijo iguales.
 */
export function tokensDelta(previous: number[], next: number[]): { start: number; deleteCount: number; data: number[] }[] {
  let start = 0;
  const max = Math.min(previous.length, next.length);
  while (start < max && previous[start] === next[start]) start++;
  if (start === previous.length && start === next.length) return [];
  let tail = 0;
  while (tail < max - start && previous[previous.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
  return [
    {
      start,
      deleteCount: previous.length - start - tail,
      data: next.slice(start, next.length - tail),
    },
  ];
}
