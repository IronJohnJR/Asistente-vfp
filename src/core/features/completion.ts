/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

import * as path from 'path';
import {
  CompletionItem,
  CompletionItemKind,
  CompletionItemTag,
  CompletionList,
  InsertTextFormat,
  InsertTextMode,
  MarkupKind,
} from 'vscode-languageserver-types';
import type { MemberDecl, Rng } from '../model';
import { VFP_BASE_CLASS_NAMES } from '../model';
import { PRIMITIVE_TYPES } from '../parser/prgParser';
import { docToMarkdown, memberSignature, paramText } from '../parser/noteMarkdown';
import type { MemberEntry } from '../index/symbolIndex';
import type { HostApi, TemplateStyle } from '../plugin';
import { uriToPath } from '../uri';
import { chainBefore, findEnclosingCall, stringCallContext, type CursorContext } from './resolve';
import { nativeFunction, nativeFunctionsWithPrefix, nativeSignature } from '../data/nativeFunctions';

/** Tope por fuente que recorre el índice y tope total: el índice puede tener decenas de miles de clases. */
const PER_SOURCE = 200;
const MAX_ITEMS = 300;

const TRIGGER_HINTS = { title: 'Parámetros', command: 'editor.action.triggerParameterHints' };

export interface CompletionSettings {
  /** Categorías que ofrece la plantilla `funcnote`. Vacío: el autor escribe la que quiera. */
  noteCategories: string[];
}

/** Los dos usos de `as` en VFP: herencia (`define class X as Y`) y declaración (`local x as String`). */
export type AsKind = 'herencia' | 'declaracion';

/** Dónde está el cursor para la completion sin receptor. Lo reciben también los plugins. */
export interface CompletionWord {
  /** Lo escrito hasta el cursor. */
  prefix: string;
  /** Rango a reemplazar: la palabra desde su inicio hasta el cursor. */
  range: Rng;
  as?: AsKind;
  /** El cursor viene después de `m.`: solo locales y parámetros. */
  afterM: boolean;
}

export function kindOf(m: MemberEntry): CompletionItemKind {
  switch (m.decl.kind) {
    case 'method':
      return CompletionItemKind.Method;
    case 'object':
      return CompletionItemKind.Field;
    default:
      return CompletionItemKind.Property;
  }
}

/** Visibilidad: `protected` solo dentro de la jerarquía; `hidden` solo en la propia clase. */
export function visible(m: MemberEntry, ctx: CursorContext, api: HostApi): boolean {
  if (m.decl.visibility === 'public') return true;
  if (!ctx.cls) return false;
  const owner = m.owner?.decl.name.toLowerCase();
  if (m.decl.visibility === 'hidden') return owner === ctx.cls.decl.name.toLowerCase();
  return api.index.hierarchyNames(ctx.cls).some((n) => n.toLowerCase() === owner);
}

/** Miembros después de `.` cuando se conoce el tipo del receptor. */
export function memberCompletion(ctx: CursorContext, api: HostApi): CompletionItem[] | undefined {
  const ll = ctx.ll;
  if (!ll || ctx.offset < 0) return undefined;
  const before = ll.masked.substring(0, ctx.offset);
  const m = /\.\s*(\w*)$/.exec(before);
  if (!m) return undefined;
  const dot = before.length - m[0].length;
  let chain = chainBefore(ll.masked, dot);
  if (chain && chain.length === 0) chain = api.resolver.withChain(ctx);
  if (!chain || chain.length === 0) return undefined;
  if (chain.length === 1 && chain[0].toLowerCase() === 'm') return undefined;
  const type = api.resolver.resolveChainType(chain, ctx);
  if (!type) return undefined;
  const after = ll.masked.substring(ctx.offset);
  const parenFollows = /^\w*\s*\(/.test(after);
  const items = new Map<string, CompletionItem>();
  type.classNames.forEach((cn, typeIdx) => {
    api.index.allMembers(cn, { fromUri: ctx.uri }).forEach((entry) => {
      if (!visible(entry, ctx, api)) return;
      const key = entry.decl.name.toLowerCase();
      if (items.has(key) || /_(access|assign)$/i.test(entry.decl.name)) return;
      const { doc, inheritedFrom } = api.index.effectiveDoc(entry);
      const docParts: string[] = [];
      if (doc) docParts.push(docToMarkdown(doc));
      if (inheritedFrom) docParts.push(`_Doc heredada de ${inheritedFrom}._`);
      docParts.push(`_${entry.owner?.decl.name ?? ''} · ${entry.layer.label}_`);
      const isMethod = entry.decl.kind === 'method';
      const ownerIsType = entry.owner?.decl.name.toLowerCase() === cn.toLowerCase();
      const item: CompletionItem = {
        label: entry.decl.name,
        kind: kindOf(entry),
        detail: memberSignature(entry.decl),
        documentation: { kind: MarkupKind.Markdown, value: docParts.join('\n\n') },
        sortText: `${typeIdx}${ownerIsType ? 0 : 1}${entry.decl.visibility === 'public' ? 0 : 1}${entry.decl.name.toLowerCase()}`,
        tags: doc?.deprecated ? [CompletionItemTag.Deprecated] : undefined,
      };
      if (isMethod && !parenFollows) {
        item.insertText = `${entry.decl.name}($0)`;
        item.insertTextFormat = InsertTextFormat.Snippet;
        item.command = { title: 'Parámetros', command: 'editor.action.triggerParameterHints' };
      }
      items.set(key, item);
    });
  });
  return [...items.values()];
}

const DEFINE_CLASS_RE = /^\s*define\s+class\b/i;
const ENDDEFINE_RE = /^\s*enddefine\b/i;
const IF_FALSE_RE = /^\s*#if\s+\.f\.\s*$/i;
const IF_RE = /^\s*#if\b/i;
const ELSE_RE = /^\s*#else\b/i;
const ENDIF_RE = /^\s*#endif\b/i;

/** Dónde está el cursor para las plantillas: dentro de una clase (con la indentación del `define class`) o no. */
interface TemplateContext {
  inClass: boolean;
  classIndent: string;
}

/**
 * Escanea desde el principio hasta la línea del cursor: el último `define class` / `enddefine` define el contexto.
 * No depende del rango del parser (mientras se escribe suele faltar el `enddefine`). Ignora comentarios, `NOTE …;`,
 * `TEXT … ENDTEXT` (ya marcados por el scanner) y bloques `#if .f. … #endif`. undefined = el cursor está en un bloque
 * desactivado.
 */
function templateContext(ctx: CursorContext): TemplateContext | undefined {
  let inClass = false;
  let classIndent = '';
  let disabledDepth = 0;
  for (let line = 0; line <= ctx.position.line && line < ctx.scanned.length; line++) {
    const s = ctx.scanned[line];
    if (s.isComment || s.isText) continue;
    const code = s.code;
    if (disabledDepth > 0) {
      if (IF_RE.test(code)) disabledDepth++;
      else if (ENDIF_RE.test(code)) disabledDepth--;
      else if (disabledDepth === 1 && ELSE_RE.test(code)) disabledDepth = 0;
      continue;
    }
    if (line === ctx.position.line) break;
    if (IF_FALSE_RE.test(code)) disabledDepth = 1;
    else if (DEFINE_CLASS_RE.test(code)) {
      inClass = true;
      classIndent = /^\s*/.exec(s.text)![0];
    } else if (ENDDEFINE_RE.test(code)) inClass = false;
  }
  return disabledDepth > 0 ? undefined : { inClass, classIndent };
}

interface Template {
  label: string;
  /** Palabras que lo ofrecen (lo escrito tiene que ser prefijo de alguna). */
  keywords: string[];
  /** Cuerpo sin indentar; cada línea se prefija con la indentación del contexto. */
  lines: string[];
  preselect?: boolean;
  sort: string;
}

/** Texto del snippet con los valores por defecto (para la vista previa). */
function snippetPreview(snippet: string): string {
  let out = snippet.replace(/\$\{\d+\|([^,|}]*)[^}]*\}/g, '$1').replace(/\$0/g, '');
  for (let prev = ''; prev !== out; ) {
    prev = out;
    out = out.replace(/\$\{\d+:([^{}]*)\}/g, '$1');
  }
  return out;
}

/** Estilo de las plantillas: lo que aporta el plugin del framework, o el del lenguaje pelado. */
function templateStyleOf(api: HostApi): Required<TemplateStyle> {
  for (const p of api.plugins()) {
    const st = p.templateStyle?.(api);
    if (st) return { separator: st.separator ?? '', indent: st.indent ?? '\t' };
  }
  return { separator: '', indent: '\t' };
}

/** Categoría del `NOTE`: un `choice` si hay categorías configuradas, texto libre si no. */
function noteCategoryField(categories: string[]): string {
  if (!categories.length) return '${1:Categoria}';
  // Las opciones de un choice de snippet no admiten `,` ni `|` sin escapar.
  return `\${1|${categories.map((c) => c.replace(/[,|\\]/g, (ch) => `\\${ch}`)).join(',')}|}`;
}

function templatesFor(inClass: boolean, s: CompletionSettings, separator: string): Template[] {
  const fnBody = (kw: string, end: string) => [
    `${kw} \${1:Nombre}( \${2:tcParametro} as \${3:String} ) as \${4:Void}`,
    '\t$0',
    end,
  ];
  const note = [
    `NOTE\t[${noteCategoryField(s.noteCategories)}] \${2:Resumen}. ;`,
    '\t\tParametros: ;',
    '\t\t\t${4:tcParametro} - ${5:Descripción}. ;',
    '\t\tRetorna: ${6:Void} - ${7:Descripción}.',
    'function ${3:Nombre}( ${4:tcParametro} as String ) as ${6:Void}',
    '\t$0',
    'endfunc',
  ];
  const sep = separator ? [separator] : [];
  if (!inClass) {
    return [
      {
        label: 'define class',
        keywords: ['define', 'class'],
        lines: ['define class ${1:Nombre} as ${2:custom}${3: of ${4:archivo}.prg}', '', '\t$0', '', 'enddefine'],
        preselect: true,
        sort: '0_define_class',
      },
      { label: 'function', keywords: ['function'], lines: fnBody('function', 'endfunc'), sort: '0_function' },
      { label: 'procedure', keywords: ['procedure'], lines: fnBody('procedure', 'endproc'), sort: '0_procedure' },
      { label: 'funcnote', keywords: ['funcnote'], lines: [...sep, ...note], sort: '0_funcnote' },
    ];
  }
  const method = (prefix: string, kw: string, end: string): string[] => [...sep, ...fnBody(`${prefix}${kw}`, end)];
  return [
    { label: 'function – método', keywords: ['function'], lines: method('', 'function', 'endfunc'), preselect: true, sort: '0_function' },
    { label: 'protected function – método', keywords: ['protected', 'function'], lines: method('protected ', 'function', 'endfunc'), sort: '0_function_protected' },
    { label: 'hidden function – método', keywords: ['hidden', 'function'], lines: method('hidden ', 'function', 'endfunc'), sort: '0_function_hidden' },
    { label: 'procedure – método', keywords: ['procedure'], lines: method('', 'procedure', 'endproc'), sort: '0_procedure' },
    { label: 'funcnote – método', keywords: ['funcnote'], lines: [...sep, ...note], sort: '0_funcnote' },
  ];
}

/**
 * Plantillas según el contexto (`define class`, `function`/`procedure` dentro o fuera de una clase, `funcnote`),
 * en minúsculas y con la indentación que corresponde. Solo cuando la línea tiene una palabra sola hasta el cursor;
 * nunca en strings, comentarios, TEXT o `#if .f.`. El separador y la indentación salen de `templateStyle`.
 */
export function templateCompletion(ctx: CursorContext, s: CompletionSettings, api: HostApi): CompletionItem[] | undefined {
  const sc = ctx.scanned[ctx.position.line];
  if (!sc || sc.isComment || sc.isText) return undefined;
  const before = sc.text.substring(0, ctx.position.character);
  const m = /^(\s*)(\w*)$/.exec(before);
  if (!m) return undefined;
  if (sc.commentStart >= 0 && ctx.position.character > sc.commentStart) return undefined;
  if (sc.strings.some((st) => ctx.position.character > st.start && ctx.position.character < st.end)) return undefined;
  const where = templateContext(ctx);
  if (!where) return undefined;
  const style = templateStyleOf(api);
  const typed = m[2].toLowerCase();
  const indent = where.inClass ? where.classIndent + style.indent : '';
  const range = { start: { line: ctx.position.line, character: 0 }, end: ctx.position };
  const items: CompletionItem[] = [];
  for (const t of templatesFor(where.inClass, s, style.separator)) {
    const kw = t.keywords.find((k) => k.startsWith(typed));
    if (!kw) continue;
    const newText = t.lines.map((l) => (l === '' ? '' : indent + l)).join('\n');
    const preview = snippetPreview(newText);
    items.push({
      label: t.label,
      kind: CompletionItemKind.Snippet,
      // Lo escrito incluye la indentación de la línea: el filtro compara contra el rango completo.
      filterText: m[1] + kw,
      sortText: t.sort,
      preselect: t.preselect,
      insertTextFormat: InsertTextFormat.Snippet,
      insertTextMode: InsertTextMode.asIs,
      textEdit: { range, newText },
      detail: where.inClass ? 'Plantilla (dentro de la clase)' : 'Plantilla',
      documentation: { kind: MarkupKind.Markdown, value: '```foxpro\n' + preview + '\n```' },
    });
  }
  // Los overrides van después: primero lo que el núcleo ofrece siempre, después lo que depende de la jerarquía.
  if (where.inClass) {
    items.push(...overrideCompletion(ctx, api, { typed, indent, filterIndent: m[1], range, separator: style.separator }));
  }
  return items.length ? items : undefined;
}

/** Palabras que ofrecen los overrides. Las mismas que las plantillas de método, sin `funcnote`. */
const OVERRIDE_KEYWORDS = ['function', 'procedure', 'protected', 'hidden'];

/** Los accesores no se ofrecen para sobrescribir: se escriben con su propiedad, no sueltos. */
const ACCESSOR_RE = /_(access|assign)$/i;

/** Etiqueta del override: `Metodo( tcA, tnB ) as Tipo`, solo con los nombres de los parámetros. */
function overrideLabel(m: MemberDecl): string {
  const params = m.params.length ? `( ${m.params.map((p) => p.name).join(', ')} )` : '()';
  return `${m.name}${params}${m.returnType ? ` as ${m.returnType}` : ''}`;
}

/**
 * Cuerpo del override, sin indentar: la firma del padre tal cual y la llamada a `dodefault()` con sus
 * parámetros, como placeholder para borrarla de una tecla. Sin retorno (o `as Void`) no lleva la local.
 */
function overrideLines(m: MemberDecl, separator: string): string[] {
  const proc = /^proc/i.test(m.keyword ?? '');
  const vis = m.visibility === 'protected' ? 'protected ' : '';
  const params = m.params.length ? `( ${m.params.map(paramText).join(', ')} )` : '()';
  const ret = m.returnType ? ` as ${m.returnType}${m.returnLib ? ` of ${m.returnLib}` : ''}` : '';
  const args = m.params.length ? ` ${m.params.map((p) => p.name).join(', ')} ` : '';
  const call = `\${1:dodefault(${args})}`;
  const body =
    m.returnType && !/^void$/i.test(m.returnType)
      ? ['\tlocal llRetorno', `\tllRetorno = ${call}`, '\t$0', '\treturn llRetorno']
      : [`\t${call}`, '\t$0'];
  return [...(separator ? [separator] : []), `${vis}${proc ? 'procedure' : 'function'} ${m.name}${params}${ret}`, ...body, proc ? 'endproc' : 'endfunc'];
}

/**
 * Métodos de los ancestros que la clase todavía no sobrescribe, para ofrecerlos junto a las plantillas.
 * El padre directo primero y, dentro de cada ancestro, alfabético; el nivel va en el `sortText` con dos
 * dígitos, porque la cadena admite hasta 64. No se ofrecen los `hidden` (no se pueden sobrescribir desde
 * la hija), los accesores ni los que ya están definidos más abajo en la cadena. La doc —el `NOTE` del
 * padre— la trae `completionItem/resolve`: armarla acá costaría una vez por ítem de la lista.
 */
function overrideCompletion(
  ctx: CursorContext,
  api: HostApi,
  o: { typed: string; indent: string; filterIndent: string; range: Rng; separator: string },
): CompletionItem[] {
  const cls = ctx.cls;
  const kw = OVERRIDE_KEYWORDS.find((k) => k.startsWith(o.typed));
  if (!cls || !kw) return [];
  const items: CompletionItem[] = [];
  const seen = new Set(cls.decl.members.map((m) => m.name.toLowerCase()));
  api.index.ancestors(cls).forEach((anc, i) => {
    const level = String(i + 1).padStart(2, '0');
    const detail = [`override de ${anc.decl.name}`];
    if (anc.layer.id !== cls.layer.id) detail.push(anc.layer.label);
    if (anc.decl.fileType === 'vcx') detail.push('VCX');
    const heredables = anc.decl.members
      .filter((m) => m.kind === 'method' && m.visibility !== 'hidden' && !ACCESSOR_RE.test(m.name) && !seen.has(m.name.toLowerCase()))
      .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    for (const m of heredables) {
      seen.add(m.name.toLowerCase());
      const newText = overrideLines(m, o.separator)
        .map((l) => (l === '' ? '' : o.indent + l))
        .join('\n');
      items.push({
        label: overrideLabel(m),
        kind: CompletionItemKind.Method,
        detail: detail.join(' · '),
        // Lo escrito incluye la indentación de la línea: el filtro compara contra el rango completo.
        filterText: o.filterIndent + kw,
        sortText: `1_${level}_${m.name.toLowerCase()}`,
        insertTextFormat: InsertTextFormat.Snippet,
        insertTextMode: InsertTextMode.asIs,
        textEdit: { range: o.range, newText },
        data: { k: 'member', name: m.name, cls: anc.decl.name } satisfies ResolveData,
      });
    }
  });
  return items;
}

const DEFINE_RE = /^\s*(define\s+class|add\s+object)\b/i;

/**
 * Dónde está el cursor para la completion sin receptor. undefined = acá no se ofrece nada:
 * comentarios, `TEXT … ENDTEXT`, strings, directivas, después de un `.` (manda `memberCompletion`)
 * y después de `of` (eso son archivos, no identificadores).
 */
export function completionWord(ctx: CursorContext): CompletionWord | undefined {
  const s = ctx.scanned[ctx.position.line];
  const ll = ctx.ll;
  if (!s || s.isComment || s.isText || !ll || ctx.offset < 0) return undefined;
  if (s.commentStart >= 0 && ctx.position.character > s.commentStart) return undefined;
  if (ll.strings.some((st) => ctx.offset > st.start && ctx.offset <= st.end)) return undefined;
  const before = ll.masked.substring(0, ctx.offset);
  if (/^\s*#/.test(ll.masked)) return undefined;
  const prefix = /(\w*)$/.exec(before)![1];
  const upToWord = before.substring(0, before.length - prefix.length);
  // Después de un punto manda la completion de miembros; `m.` es el prefijo de variable de memoria.
  const afterM = /\bm\s*\.\s*$/i.test(upToWord);
  if (!afterM && /\.\s*$/.test(upToWord)) return undefined;
  if (/\bof\s+[\w.\\:-]*$/i.test(before)) return undefined;
  const range: Rng = {
    start: { line: ctx.position.line, character: ctx.position.character - prefix.length },
    end: ctx.position,
  };
  if (afterM) return { prefix, range, afterM };
  const as = /\bas\s+\w*$/i.test(before) ? (DEFINE_RE.test(ll.masked) ? 'herencia' : 'declaracion') : undefined;
  return { prefix, range, as, afterM };
}

/** `.Metodo()` dentro de un `with this`; `this.Metodo()` en el resto. */
function receiverFor(ctx: CursorContext, api: HostApi): string {
  const chain = api.resolver.withChain(ctx);
  return chain && chain.length === 1 && /^this$/i.test(chain[0]) ? '.' : 'this.';
}

/** Nombre de archivo con el que se escribe `OF …`. */
function fileOfClass(name: string, ctx: CursorContext, api: HostApi): string | undefined {
  const e = api.index.getClass(name, { fromUri: ctx.uri });
  if (!e) return undefined;
  const uri = e.fileUri ?? e.decl.uri;
  if (uri === ctx.uri) return undefined;
  const f = api.index.getFile(uri);
  const src = e.decl.sourcePath ?? (typeof f?.lookupName === 'string' ? f.lookupName : uriToPath(e.decl.uri));
  const base = path.basename(src.replace(/\\/g, '/'));
  if (!base || base.includes('://')) return undefined;
  return /\.\w+$/.test(base) ? base : `${base}.prg`;
}

/** Lo que el `completionItem/resolve` necesita para traer la doc del ítem elegido. */
export type ResolveData =
  | { k: 'member'; name: string; cls?: string }
  | { k: 'proc'; name: string; uri: string }
  | { k: 'class'; name: string }
  | { k: 'native'; name: string };

/**
 * Completion al escribir una palabra suelta, sin receptor. Las fuentes van en un orden fijo, que es el
 * contrato del gancho `completionItems`: 1 locales y parámetros, 2 miembros de la clase, 3 globales
 * (plugins), 4 clases y tipos tras `as`, 5 procedimientos, 6 funciones nativas de VFP. Las plantillas
 * usan `0_`, así que quedan arriba de todo.
 */
export function identifierCompletion(ctx: CursorContext, api: HostApi): CompletionList | undefined {
  const w = completionWord(ctx);
  if (!w) return undefined;
  const lower = w.prefix.toLowerCase();
  const starts = (name: string): boolean => name.toLowerCase().startsWith(lower);
  const items: CompletionItem[] = [];
  const seen = new Set<string>();
  let truncated = false;
  const add = (item: CompletionItem & { label: string }): void => {
    const key = item.label.toLowerCase();
    if (seen.has(key)) return;
    if (items.length >= MAX_ITEMS) {
      truncated = true;
      return;
    }
    seen.add(key);
    items.push({ ...item, textEdit: item.textEdit ?? { range: w.range, newText: item.label } });
  };
  const fromPlugins = (): void => {
    for (const p of api.plugins()) {
      for (const item of p.completionItems?.(w, ctx, api) ?? []) {
        if (item.label) add(item as CompletionItem & { label: string });
      }
    }
  };

  // 4. Clases y tipos, según el uso del `as`. Es el único contexto en el que un nombre de clase es válido.
  if (w.as) {
    if (w.as === 'declaracion') {
      for (const t of PRIMITIVE_TYPES) {
        if (starts(t)) add({ label: t, kind: CompletionItemKind.Keyword, detail: 'tipo', sortText: `40${t.toLowerCase()}` });
      }
    } else {
      for (const n of VFP_BASE_CLASS_NAMES) {
        if (starts(n)) add({ label: n, kind: CompletionItemKind.Class, detail: 'clase base de VFP', sortText: `42${n.toLowerCase()}` });
      }
    }
    // Las clases se ofrecen también con la palabra vacía: el tope por fuente ya acota el trabajo.
    const rest = (ctx.lines[ctx.position.line] ?? '').substring(ctx.position.character);
    const withOf = w.as === 'herencia' && !/^\w*\s+of\b/i.test(rest);
    const hits = api.index.classesWithPrefix(w.prefix, PER_SOURCE);
    truncated ||= hits.truncated;
    for (const c of hits.items) {
      const name = c.decl.name;
      const lib = withOf ? fileOfClass(name, ctx, api) : undefined;
      add({
        label: name,
        kind: CompletionItemKind.Class,
        detail: c.decl.parent ? `as ${c.decl.parent} · ${c.layer.label}` : c.layer.label,
        sortText: `41${name.toLowerCase()}`,
        textEdit: { range: w.range, newText: lib ? `${name} of ${lib}` : name },
        data: { k: 'class', name } satisfies ResolveData,
      });
    }
    // Clases que el plugin conoce y el índice no (por ejemplo, generados que no se parsean).
    fromPlugins();
    return { isIncomplete: truncated || !lower, items };
  }

  // En el cuerpo de una clase, fuera de un método, solo son válidas las declaraciones (`oX = null`).
  if (ctx.cls && !ctx.member) return { isIncomplete: false, items: [] };

  // 1. Locales y parámetros del método actual.
  for (const v of ctx.member?.locals ?? []) {
    if (!starts(v.name)) continue;
    const what = v.kind === 'parameter' ? 'parámetro' : v.kind === 'local' ? 'local' : v.kind;
    add({
      label: v.name,
      kind: CompletionItemKind.Variable,
      detail: v.type ? `${what} as ${v.type}` : what,
      sortText: `1${v.name.toLowerCase()}`,
    });
  }
  for (const p of ctx.member?.params ?? []) {
    if (starts(p.name)) {
      add({
        label: p.name,
        kind: CompletionItemKind.Variable,
        detail: p.type ? `parámetro as ${p.type}` : 'parámetro',
        sortText: `1${p.name.toLowerCase()}`,
      });
    }
  }
  if (w.afterM) return { isIncomplete: false, items };

  // 2. Miembros propios y heredados, con el receptor que corresponde: sin él sería una variable.
  if (ctx.cls && ctx.member) {
    const recv = receiverFor(ctx, api);
    for (const e of api.index.allMembers(ctx.cls.decl.name, { fromUri: ctx.uri })) {
      const name = e.decl.name;
      if (!starts(name) || /_(access|assign)$/i.test(name) || !visible(e, ctx, api)) continue;
      const isMethod = e.decl.kind === 'method';
      add({
        label: name,
        kind: kindOf(e),
        detail: `${recv}${memberSignature(e.decl)}`,
        sortText: `2${name.toLowerCase()}`,
        tags: e.decl.doc?.deprecated ? [CompletionItemTag.Deprecated] : undefined,
        insertTextFormat: isMethod ? InsertTextFormat.Snippet : undefined,
        command: isMethod ? TRIGGER_HINTS : undefined,
        textEdit: { range: w.range, newText: `${recv}${name}${isMethod ? '($0)' : ''}` },
        data: { k: 'member', name, cls: e.owner?.decl.name } satisfies ResolveData,
      });
    }
  }

  // 3. `_screen` y las globales que aporte el plugin del framework.
  if (starts('_screen')) {
    add({ label: '_screen', kind: CompletionItemKind.Variable, detail: 'pantalla de VFP', sortText: '3_screen' });
  }
  fromPlugins();

  // 5. Procedimientos del índice y 6. funciones nativas de VFP.
  if (lower) {
    const procs = api.index.proceduresWithPrefix(w.prefix, PER_SOURCE);
    truncated ||= procs.truncated;
    for (const p of procs.items) {
      const name = p.decl.name;
      add({
        label: name,
        kind: CompletionItemKind.Function,
        detail: `${memberSignature(p.decl)} · ${p.layer.label}`,
        sortText: `5${name.toLowerCase()}`,
        insertTextFormat: InsertTextFormat.Snippet,
        command: TRIGGER_HINTS,
        textEdit: { range: w.range, newText: `${name}($0)` },
        data: { k: 'proc', name, uri: p.decl.uri } satisfies ResolveData,
      });
    }
    for (const fn of nativeFunctionsWithPrefix(w.prefix, PER_SOURCE)) {
      add({
        label: fn.name,
        kind: CompletionItemKind.Function,
        detail: nativeSignature(fn.name, false)?.[0].label,
        sortText: `6${fn.name.toLowerCase()}`,
        insertTextFormat: InsertTextFormat.Snippet,
        command: TRIGGER_HINTS,
        textEdit: { range: w.range, newText: `${fn.name}($0)` },
        data: { k: 'native', name: fn.name } satisfies ResolveData,
      });
    }
  }
  return { isIncomplete: truncated || !lower, items };
}

/**
 * Argumentos de `dodefault(`: los parámetros del método que se está escribiendo, recortados a los que
 * recibe el del padre. Pasar de más da error en tiempo de ejecución; de menos es válido —los que faltan
 * llegan como `.F.`—, así que si el padre recibe más se pasan todos los de la hija. Va preseleccionado y
 * primero: dentro de un override es casi siempre lo que se quiere escribir. Solo en el primer argumento,
 * porque el ítem inserta la lista entera. La resolución del padre es la de `resolveCall`, la misma que usa
 * la ayuda de parámetros, así que las dos muestran el mismo método.
 */
export function dodefaultArgsCompletion(ctx: CursorContext, api: HostApi): CompletionItem | undefined {
  const ll = ctx.ll;
  if (!ll || ctx.offset < 0 || !ctx.cls || !ctx.member?.params.length) return undefined;
  const call = findEnclosingCall(ll, ctx.offset);
  if (!call || call.argIndex !== 0 || call.callee.toLowerCase() !== 'dodefault') return undefined;
  const parent = api.resolver.resolveCall(call, ctx)[0];
  if (!parent?.decl.params.length) return undefined;
  const label = ctx.member.params
    .slice(0, parent.decl.params.length)
    .map((p) => p.name)
    .join(', ');
  const owner = parent.owner ? `${parent.owner.decl.name}.` : '';
  const range = completionWord(ctx)?.range ?? { start: ctx.position, end: ctx.position };
  return {
    label,
    kind: CompletionItemKind.Snippet,
    detail: `argumentos para ${owner}${parent.decl.name}`,
    sortText: '0_dodefault',
    preselect: true,
    textEdit: { range, newText: label },
  };
}

/** `completionItem/resolve`: la doc (`NOTE`) se arma recién para el ítem que el usuario mira. */
export function resolveCompletionItem(item: CompletionItem, api: HostApi): CompletionItem {
  const d = item.data as ResolveData | undefined;
  if (!d || item.documentation) return item;
  const parts: string[] = [];
  const withDoc = (entry: MemberEntry): void => {
    const { doc, inheritedFrom } = api.index.effectiveDoc(entry);
    if (doc) parts.push(docToMarkdown(doc));
    if (inheritedFrom) parts.push(`_Doc heredada de ${inheritedFrom}._`);
    parts.push(`_${entry.owner ? `${entry.owner.decl.name} · ` : ''}${entry.layer.label}_`);
  };
  if (d.k === 'member' && d.cls) {
    const e = api.index.findMember(d.cls, d.name);
    if (e) withDoc(e);
  } else if (d.k === 'proc') {
    const e = api.index.procedures(d.name, { fromUri: d.uri })[0];
    if (e) withDoc(e);
  } else if (d.k === 'class') {
    const c = api.index.getClass(d.name);
    if (c) {
      if (c.decl.doc) parts.push(docToMarkdown(c.decl.doc));
      parts.push(`_${c.decl.parent ? `as ${c.decl.parent} · ` : ''}${c.layer.label}_`);
    }
  } else if (d.k === 'native') {
    const fn = nativeFunction(d.name);
    if (fn) parts.push(fn.description, '_Función nativa de VFP._');
  }
  return parts.length ? { ...item, documentation: { kind: MarkupKind.Markdown, value: parts.join('\n\n') } } : item;
}

/**
 * Entrada única de la completion: literal dentro de una llamada (lo resuelve el plugin que conozca esa
 * fábrica), miembros después de `.`, o identificador suelto más las plantillas.
 */
export function completion(ctx: CursorContext, s: CompletionSettings, api: HostApi): CompletionList {
  const ll = ctx.ll;
  const str = ll && ctx.offset >= 0 ? ll.strings.find((x) => ctx.offset > x.start && ctx.offset <= x.end) : undefined;
  if (ll && str) {
    const call = stringCallContext(ll, str.start, str.end, str.value);
    if (call) {
      for (const p of api.plugins()) {
        const list = p.stringCompletion?.(call, ctx, api);
        if (list) return list;
      }
    }
    return { isIncomplete: false, items: [] };
  }
  const members = memberCompletion(ctx, api);
  if (members) return { isIncomplete: false, items: members };
  const dodefault = dodefaultArgsCompletion(ctx, api);
  const ident = identifierCompletion(ctx, api);
  // Plantillas por palabra: incompletas para que se recalculen al seguir escribiendo (eligen la palabra clave).
  const templates = templateCompletion(ctx, s, api);
  return {
    isIncomplete: !!ident?.isIncomplete || !!templates,
    items: [...(dodefault ? [dodefault] : []), ...(templates ?? []), ...(ident?.items ?? [])],
  };
}
