/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

/**
 * Rename en dos niveles.
 *
 * **Nivel 1 (P1.7): variables locales y parámetros**, dentro de su método. Es el caso de alcance
 * cerrado, el único que se puede cambiar **completo**: la declaración, los usos, la firma y los
 * `m.nombre` del método, y nada más.
 *
 * **Nivel 2 (P1.8): métodos y propiedades**, en toda la familia. Cambiar solo la definición, o solo
 * un override, es el error caro: los overrides que quedan con el nombre viejo dejan de redefinir
 * nada y pasan a ser métodos nuevos que nadie llama, sin un error visible hasta que el programa
 * corre. Por eso se cambian juntos la definición raíz, todos los overrides, sus `_Access`/`_Assign`
 * y los usos con receptor de la jerarquía.
 *
 * Lo que no se puede garantizar se rechaza con un mensaje, o se deja como cambio **a confirmar**,
 * en lugar de hacerlo a medias.
 */

import { AnnotatedTextEdit, ChangeAnnotation, TextDocumentEdit, TextEdit, WorkspaceEdit } from 'vscode-languageserver-types';
import type { MemberDecl, Rng, VarDecl } from '../model';
import type { ClassEntry, MemberEntry, SymbolIndex } from '../index/symbolIndex';
import type { HostApi, ResolvedTarget } from '../plugin';
import { variableOccurrences, variableScope } from './context';
import { findReferences } from './references';
import type { CursorContext } from './resolve';

/** Error con el motivo por el que no se puede renombrar. El host lo manda como respuesta de error. */
export class RenameError extends Error {}

export const SOLO_SOPORTADOS = 'Por ahora solo se renombran variables locales, parámetros, métodos y propiedades.';
export const CON_MACROS = 'El método usa macros (&): el nombre puede armarse en tiempo de ejecución, así que el cambio no sería seguro.';
export const NO_CLASES = 'No se renombran clases: el nombre también viaja en strings (createobject y las fábricas), y eso no siempre se puede seguir.';
export const SOLO_DE_CLASE = 'Por ahora solo se renombran los métodos y propiedades de una clase, no los procedimientos sueltos.';
export const ANOTACION_STRING = 'enString';
export const ANOTACION_HEURISTICO = 'receptorDesconocido';

/** Mensaje cuando el cursor está sobre un uso cuyo receptor no se pudo tipar. */
export const receptorDesconocido = (word: string): string =>
  `No se sabe de qué clase es "${word}": abrí su definición (F12) y renombrá desde ahí.`;

const IDENTIFICADOR_RE = /^[A-Za-z_]\w*$/;

/** Alcances que no terminan en el método: renombrar solo acá dejaría usos sin cambiar. */
const FUERA_DEL_METODO: VarDecl['kind'][] = ['public', 'private', 'this'];

/** Lo que acompaña a una propiedad: se renombra con ella o deja de ser su accesor. */
const SUFIJOS = ['', '_Access', '_Assign'];

/**
 * Por qué este archivo no se puede editar en un refactor, o undefined si sí se puede.
 *
 * El núcleo pone lo que es de Visual FoxPro; lo demás lo nombran los plugins con el gancho
 * `readOnly`, porque el motivo lo tiene que escribir quien sabe de dónde salió el archivo.
 */
export function readOnlyReason(uri: string, api: HostApi): string | undefined {
  // Primero los plugins: el suyo es el motivo útil. Un generado también se lee solo por
  // encabezados, pero lo que hay que decirle a quien renombra es que lo escribe otro programa.
  for (const p of api.plugins()) {
    const motivo = p.readOnly?.(uri, api);
    if (motivo) return motivo;
  }
  const file = api.index.getFile(uri);
  if (file?.parsed.classes.some((c) => c.fileType === 'vcx')) return 'una clase VCX';
  if (file?.parsed.headersOnly) return 'un archivo del que solo se leyeron los encabezados';
  if (!uri.startsWith('file:')) return 'una ubicación que no es un archivo del disco';
  return undefined;
}

/** Motivo por el que una declaración no se puede tocar: su archivo, o una posición aproximada. */
function declaracionNoEditable(decl: { uri: string; approximate?: boolean }, api: HostApi): string | undefined {
  if (decl.approximate) return 'una declaración de la que no se sabe la línea exacta';
  return readOnlyReason(decl.uri, api);
}

interface ObjetivoVariable {
  tipo: 'variable';
  word: string;
  range: Rng;
  decl: VarDecl;
  scope: { startLine: number; endLine: number };
}

/** Declaración que hay que cambiar, con el sufijo que lleva el nombre nuevo (`` | `_Access`…). */
interface Declaracion {
  decl: MemberDecl;
  owner: ClassEntry;
  sufijo: string;
}

interface ObjetivoMiembro {
  tipo: 'miembro';
  word: string;
  range: Rng;
  /** Declaración más alta de la jerarquía: la que manda. */
  raiz: MemberEntry;
  /** La raíz y todas sus subclases: dónde puede haber un override. */
  clases: ClassEntry[];
  declaraciones: Declaracion[];
}

type Objetivo = ObjetivoVariable | ObjetivoMiembro;

/** Qué hay bajo el cursor, si se puede renombrar; si no, un `RenameError` con el motivo. */
function objetivo(ctx: CursorContext, api: HostApi): Objetivo {
  const target = api.resolver.resolveAt(ctx);
  if (!target) throw new RenameError(SOLO_SOPORTADOS);
  if (target.kind === 'variable' && target.variable) return objetivoVariable(ctx, target, target.variable);
  if (target.kind === 'class') throw new RenameError(NO_CLASES);
  if (target.kind === 'member' || target.kind === 'procedure') return objetivoMiembro(api, target);
  throw new RenameError(SOLO_SOPORTADOS);
}

function objetivoVariable(ctx: CursorContext, target: ResolvedTarget, variable: VarDecl): ObjetivoVariable {
  if (FUERA_DEL_METODO.includes(variable.kind)) throw new RenameError(SOLO_SOPORTADOS);
  const scope = variableScope(ctx, true);
  if (usaMacros(ctx, scope)) throw new RenameError(CON_MACROS);
  return { tipo: 'variable', word: target.word, range: target.range, decl: variable, scope };
}

/**
 * La familia del miembro bajo el cursor: la declaración raíz, sus subclases y todas las
 * declaraciones a cambiar (el miembro y, si es propiedad, sus `_Access` y `_Assign`).
 */
function objetivoMiembro(api: HostApi, target: ResolvedTarget): ObjetivoMiembro {
  const member = target.members?.[0];
  if (!member) throw new RenameError(SOLO_SOPORTADOS);
  if (target.heuristic) throw new RenameError(receptorDesconocido(target.word));
  if (!member.owner) throw new RenameError(SOLO_DE_CLASE);
  const index = api.index;
  const lower = member.decl.name.toLowerCase();
  // `ancestors` va de cerca a lejos: el último que lo declara es la raíz.
  let raiz = member;
  for (const c of index.ancestors(member.owner)) {
    const m = c.decl.members.find((mm) => mm.name.toLowerCase() === lower);
    if (m) raiz = { decl: m, owner: c, layer: c.layer };
  }
  const owner = raiz.owner!;
  const clases = [owner, ...index.descendants(owner.decl.name)];
  const declaraciones: Declaracion[] = [];
  for (const c of clases) {
    for (const sufijo of SUFIJOS) {
      const buscado = (lower + sufijo).toLowerCase();
      const decl = c.decl.members.find((mm) => mm.name.toLowerCase() === buscado);
      if (decl) declaraciones.push({ decl, owner: c, sufijo });
    }
  }
  return { tipo: 'miembro', word: target.word, range: target.range, raiz, clases, declaraciones };
}

/**
 * `&` en el código del método: sustitución de macro.
 * Se mira `masked`, que no tiene el contenido de los strings ni el comentario `&&` final, y que
 * queda vacío en las líneas de comentario y dentro de `TEXT…ENDTEXT`.
 */
function usaMacros(ctx: CursorContext, scope: { startLine: number; endLine: number }): boolean {
  for (let line = scope.startLine; line <= scope.endLine && line < ctx.scanned.length; line++) {
    if (ctx.scanned[line].masked.includes('&')) return true;
  }
  return false;
}

/** Rango que va a cambiar y nombre actual, o un `RenameError` con el motivo del rechazo. */
export function prepareRename(ctx: CursorContext, api: HostApi): { range: Rng; placeholder: string } {
  const o = objetivo(ctx, api);
  if (o.tipo === 'miembro') {
    const motivo = declaracionNoEditable(o.raiz.decl, api);
    if (motivo) throw new RenameError(`"${o.raiz.decl.name}" se define en ${motivo}, que no se puede editar.`);
    return { range: o.range, placeholder: o.raiz.decl.name };
  }
  return { range: o.range, placeholder: o.word };
}

export interface RenameOptions {
  /** El cliente soporta `changeAnnotations` (vista previa con cambios a confirmar). */
  annotations?: boolean;
}

export interface RenameResult {
  edit: WorkspaceEdit;
  /** Cuántos lugares se cambian. */
  cambios: number;
  /** Lo que se encontró y no se cambia, agrupado por motivo. */
  omitidos: { motivo: string; cantidad: number }[];
  /** Clases de la familia. Con más de una, el aviso de repos consumidores tiene sentido. */
  clases: number;
}

/** Junta las ediciones por archivo, descarta duplicados y cuenta lo que no se puede tocar. */
class Cambios {
  private porUri = new Map<string, (TextEdit | AnnotatedTextEdit)[]>();
  private vistos = new Set<string>();
  private motivos = new Map<string, string | undefined>();
  readonly omitidos = new Map<string, number>();
  readonly anotaciones = new Set<string>();

  constructor(
    private api: HostApi,
    private annotations: boolean,
  ) {}

  /** Un cambio. Con `annotationId` es un cambio a confirmar: sin vista previa, no se hace. */
  add(uri: string, range: Rng, texto: string, annotationId?: string, motivoPropio?: string): void {
    const key = `${uri}|${range.start.line}|${range.start.character}`;
    if (this.vistos.has(key)) return;
    this.vistos.add(key);
    const motivo = motivoPropio ?? this.motivoDe(uri);
    if (motivo) {
      this.omitidos.set(motivo, (this.omitidos.get(motivo) ?? 0) + 1);
      return;
    }
    if (annotationId) {
      if (!this.annotations) return;
      this.anotaciones.add(annotationId);
    }
    const lista = this.porUri.get(uri) ?? [];
    if (!this.porUri.has(uri)) this.porUri.set(uri, lista);
    lista.push(annotationId ? AnnotatedTextEdit.replace(range, texto, annotationId) : TextEdit.replace(range, texto));
  }

  private motivoDe(uri: string): string | undefined {
    if (!this.motivos.has(uri)) this.motivos.set(uri, readOnlyReason(uri, this.api));
    return this.motivos.get(uri);
  }

  get total(): number {
    let n = 0;
    for (const edits of this.porUri.values()) n += edits.length;
    return n;
  }

  resultado(clases: number): RenameResult {
    const documentChanges: TextDocumentEdit[] = [...this.porUri].map(([uri, edits]) => ({ textDocument: { uri, version: null }, edits }));
    const edit: WorkspaceEdit = { documentChanges };
    if (this.anotaciones.size) {
      edit.changeAnnotations = {};
      if (this.anotaciones.has(ANOTACION_STRING)) {
        edit.changeAnnotations[ANOTACION_STRING] = ChangeAnnotation.create(
          'Dentro de un string',
          true,
          'Puede ser el nombre (por ejemplo en evaluate o pemstatus) o un texto que se escribe igual.',
        );
      }
      if (this.anotaciones.has(ANOTACION_HEURISTICO)) {
        edit.changeAnnotations[ANOTACION_HEURISTICO] = ChangeAnnotation.create(
          'Receptor de tipo desconocido',
          true,
          'El objeto no se pudo tipar: puede ser este miembro o uno de otra clase que se llama igual.',
        );
      }
    }
    return {
      edit,
      cambios: this.total,
      omitidos: [...this.omitidos].map(([motivo, cantidad]) => ({ motivo, cantidad })).sort((a, b) => b.cantidad - a.cantidad),
      clases,
    };
  }
}

/**
 * Cambios del rename.
 *
 * Los usos dentro de un literal de texto (`evaluate("lcX")`, `pemstatus(loX, "Arrancar", 5)`) y los
 * usos con receptor sin tipar van como cambio **a confirmar**: pueden ser este nombre o cualquier
 * otra cosa que se escriba igual. Si el cliente no sabe mostrarlos sin aplicar, se dejan afuera: no
 * se cambia a ciegas algo que puede romper un `evaluate()`.
 */
export async function renameEdits(ctx: CursorContext, newName: string, api: HostApi, options: RenameOptions = {}): Promise<RenameResult> {
  const o = objetivo(ctx, api);
  const nombre = newName.trim();
  if (!IDENTIFICADOR_RE.test(nombre)) throw new RenameError(`"${newName}" no es un nombre válido para VFP.`);
  return o.tipo === 'variable' ? renombrarVariable(ctx, o, nombre, api, options) : renombrarMiembro(o, nombre, api, options);
}

function renombrarVariable(ctx: CursorContext, o: ObjetivoVariable, nombre: string, api: HostApi, options: RenameOptions): RenameResult {
  const lower = nombre.toLowerCase();
  if (lower !== o.word.toLowerCase()) {
    const choque = (ctx.member?.locals ?? []).find((v) => v.name.toLowerCase() === lower);
    if (choque) throw new RenameError(`Ya hay ${choque.kind === 'parameter' ? 'un parámetro' : 'una variable'} "${choque.name}" en este método.`);
  }
  const c = new Cambios(api, !!options.annotations);
  for (const uso of variableOccurrences(ctx, o.word, o.scope)) {
    c.add(ctx.uri, uso.range, nombre, uso.inString ? ANOTACION_STRING : undefined);
  }
  return c.resultado(0);
}

async function renombrarMiembro(o: ObjetivoMiembro, nombre: string, api: HostApi, options: RenameOptions): Promise<RenameResult> {
  const motivoRaiz = declaracionNoEditable(o.raiz.decl, api);
  if (motivoRaiz) throw new RenameError(`"${o.raiz.decl.name}" se define en ${motivoRaiz}, que no se puede editar.`);
  validarContraLaFamilia(o, nombre, api.index);

  const c = new Cambios(api, !!options.annotations);
  for (const d of o.declaraciones) {
    c.add(d.decl.uri, d.decl.nameRange, nombre + d.sufijo, undefined, declaracionNoEditable(d.decl, api));
  }
  // Una búsqueda por nombre: el miembro y, si es propiedad, cada accesor que exista. La raíz es la
  // que se busca, porque `findReferences` arma la jerarquía desde su dueño (ancestros y subclases).
  for (const [sufijo, entry] of representantes(o)) {
    const target: ResolvedTarget = { kind: 'member', word: entry.decl.name, range: entry.decl.nameRange, members: [entry] };
    const refs = await findReferences(target, api, false, { includeHeuristic: true, stringHits: true });
    const texto = nombre + sufijo;
    for (const l of refs.exact) c.add(l.uri, l.range, texto);
    for (const l of refs.heuristic) c.add(l.uri, l.range, texto, ANOTACION_HEURISTICO);
    for (const l of refs.strings) c.add(l.uri, l.range, texto, ANOTACION_STRING);
  }
  return c.resultado(o.clases.length);
}

/** Un miembro por sufijo para buscar sus usos: el de la raíz si existe, si no el primero que haya. */
function representantes(o: ObjetivoMiembro): Map<string, MemberEntry> {
  const raizOwner = o.raiz.owner!.decl.name.toLowerCase();
  const out = new Map<string, MemberEntry>();
  for (const d of o.declaraciones) {
    const actual = out.get(d.sufijo);
    if (actual && actual.owner!.decl.name.toLowerCase() === raizOwner) continue;
    out.set(d.sufijo, { decl: d.decl, owner: d.owner, layer: d.owner.layer });
  }
  return out;
}

/** El nombre nuevo no puede chocar con otro miembro de la familia ni de sus ancestros. */
function validarContraLaFamilia(o: ObjetivoMiembro, nombre: string, index: SymbolIndex): void {
  const lower = nombre.toLowerCase();
  const propios = new Set(SUFIJOS.map((s) => (o.raiz.decl.name + s).toLowerCase()));
  if (propios.has(lower)) return;
  const nuevos = new Set(SUFIJOS.map((s) => (nombre + s).toLowerCase()));
  for (const c of o.clases) {
    for (const m of index.allMembers(c.decl.name)) {
      const key = m.decl.name.toLowerCase();
      if (propios.has(key) || !nuevos.has(key)) continue;
      throw new RenameError(`Ya hay un miembro "${m.decl.name}" en "${m.owner?.decl.name ?? c.decl.name}".`);
    }
  }
}

/**
 * Aviso para el usuario después de aplicar el rename, o undefined si no hay nada que decir.
 * Es lo único que queda: el protocolo no tiene dónde poner avisos en la respuesta de un rename.
 */
export function renameWarning(r: RenameResult, sinConsumidores: boolean): string | undefined {
  const partes: string[] = [];
  if (r.omitidos.length) {
    const detalle = r.omitidos.map((o) => `${o.cantidad} en ${o.motivo}`).join(', ');
    const total = r.omitidos.reduce((n, o) => n + o.cantidad, 0);
    partes.push(`Se renombraron ${r.cambios} lugares. ${total === 1 ? 'Quedó 1 sin cambiar' : `Quedaron ${total} sin cambiar`}: ${detalle}. Revisalos a mano.`);
  }
  if (sinConsumidores && r.clases > 1) {
    partes.push('No hay repos consumidores configurados (downstreamRoots): si alguno redefine este miembro, no se actualizó.');
  }
  return partes.length ? partes.join(' ') : undefined;
}
