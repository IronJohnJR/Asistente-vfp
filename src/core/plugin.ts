/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

import type { CodeAction, CompletionItem, CompletionList, Connection, Diagnostic, ServerCapabilities, SignatureInformation } from 'vscode-languageserver';
import { ParseDiagnostic, ParsedFile, Rng, VarDecl } from './model';
import { ClassEntry, FileEntry, LayerInfo, MemberEntry, SymbolIndex } from './index/symbolIndex';
import type { CursorContext, Resolver } from './features/resolve';
import type { RuleRegistry } from './features/rules';
import type { CompletionWord } from './features/completion';
import type { Tracer } from './trace';

/** Raíz a indexar. */
export interface RootSpec {
  path: string;
  layer: LayerInfo;
}

/** Resultado de inferir el tipo de un receptor. */
export interface TypeResult {
  /** Clases candidatas, la preferida primero. */
  classNames: string[];
  heuristic?: boolean;
  /** Explicación para el hover (por ejemplo "goGlobal.Mensajes → Mensajes"). */
  note?: string;
}

/** Lo que hay bajo el cursor, resuelto. */
export interface ResolvedTarget {
  kind: 'class' | 'member' | 'procedure' | 'file' | 'variable' | 'none';
  word: string;
  range: Rng;
  classes?: ClassEntry[];
  members?: MemberEntry[];
  files?: string[];
  variable?: VarDecl;
  /** Varias ubicaciones válidas (peek), no una ambigüedad. */
  multi?: boolean;
  /** Resolución heurística (por nombre). */
  heuristic?: boolean;
  receiverType?: TypeResult;
  /** Markdown adicional para el hover. */
  hoverExtra?: string[];
}

/** Llamada que contiene un string literal bajo el cursor. */
export interface StringCallContext {
  callee: string;
  receiver: string;
  argIndex: number;
  literal: string;
  /** Literales de todos los argumentos (undefined si no es literal). */
  literals: (string | undefined)[];
  range: Rng;
}

export interface TypeResolver {
  /** Tipo de una cadena de receptor (`['_screen','app','sesion']`). undefined = no sabe. */
  resolveChain(chain: string[], ctx: CursorContext, api: HostApi): TypeResult | undefined;
}

export interface StringResolver {
  resolveString(call: StringCallContext, ctx: CursorContext, api: HostApi): ResolvedTarget | undefined;
}

export interface HostApi {
  connection: Connection;
  index: SymbolIndex;
  resolver: Resolver;
  /**
   * Las reglas de diagnóstico de este host. Un plugin registra las suyas en `register()`:
   * `api.rules.register(...MIS_REGLAS)`. De ahí salen la severidad y el link a la documentación.
   */
  rules: RuleRegistry;
  /** Los plugins cargados, para que un feature del núcleo consulte sus ganchos. */
  plugins(): VfpPlugin[];
  /** Configuración completa recibida del cliente (todas las secciones pedidas). */
  settings(): Record<string, unknown>;
  /** Carpetas del workspace, con el proyecto activo primero (la del `.code-workspace`, `"path": "."`). */
  workspaceRoots(): string[];
  /** Texto actual de un documento (abierto o en disco). */
  getText(uri: string): Promise<string | undefined>;
  cursorContext(uri: string, position: { line: number; character: number }): Promise<CursorContext | undefined>;
  log(message: string): void;
  /** Pide reindexar todo. */
  reindex(): Promise<void>;
  /** Cronómetro del servidor (setting `<sección>.trace`). */
  tracer: Tracer;
  /**
   * Envuelve un handler LSP del plugin para que la traza registre cuánto tardó. Es el mismo
   * envoltorio que usa el núcleo; con `trace: "off"` no toma el tiempo.
   */
  traced<A extends unknown[], R>(label: string, handler: (...args: A) => R): (...args: A) => R;
}

export interface VfpPlugin {
  id: string;
  /** Secciones de configuración adicionales que necesita el plugin. */
  configSections?: string[];
  /** Llamadas cuyos argumentos registra el parser (en minúsculas). */
  callNames?: string[];
  typeResolvers?: TypeResolver[];
  /**
   * Tipo del lado derecho de una asignación que el núcleo no sabe resolver: las fábricas del
   * framework (`loX = CrearPieza("Motor")`). El núcleo ya resuelve `createobject()`,
   * `newobject()` y los encadenamientos (`this.CrearAlgo()`).
   */
  assignedFrom?(rhs: string, ctx: CursorContext, api: HostApi): TypeResult | undefined;
  stringResolvers?: StringResolver[];
  capabilities?(): Partial<ServerCapabilities>;
  /** Raíces adicionales a indexar. */
  roots?(api: HostApi): Promise<RootSpec[]>;
  /** Carga índices externos (por ejemplo `.symbols`) después de indexar las fuentes. */
  afterIndex?(api: HostApi): Promise<void>;
  /** Registra handlers LSP adicionales. */
  register?(api: HostApi): void;
  /** Diagnósticos adicionales para un archivo abierto. */
  diagnose?(file: FileEntry, ctx: { text: string; lines: string[] }, api: HostApi): ParseDiagnostic[];
  /** Permite reemplazar o filtrar los diagnósticos del parser (por ejemplo, reclasificar D1). */
  transformDiagnostics?(diagnostics: ParseDiagnostic[], file: FileEntry, api: HostApi): ParseDiagnostic[];
  /** Firmas para llamadas que no resolvió el índice (por ejemplo, funciones nativas de VFP). */
  signatureFallback?(callee: string, hasReceiver: boolean): SignatureInformation[] | undefined;
  /** Code actions adicionales. */
  codeActions?(uri: string, diagnostics: Diagnostic[], range: Rng, api: HostApi): Promise<CodeAction[]> | CodeAction[];
  /** Markdown extra para el hover de un target. */
  hover?(target: ResolvedTarget, ctx: CursorContext, api: HostApi): string[] | undefined;
  /** Opciones de parseo por archivo (por ejemplo, encabezados para generados). */
  parseHint?(path: string, api: HostApi): { headersOnly?: boolean; skip?: boolean } | undefined;
  /**
   * Excluye un archivo de los resultados heurísticos por nombre (receptor de tipo desconocido),
   * por ejemplo mocks o generados. Si todos quedan excluidos, se conservan.
   */
  excludeHeuristic?(uri: string, api: HostApi): boolean;
  /**
   * Excluye un archivo de las búsquedas que recorren todo el workspace (Find References, Call
   * Hierarchy). Distinto de `excludeHeuristic`, que solo filtra candidatos por nombre y conserva la
   * lista si quedara vacía: acá el archivo directamente no se lee.
   */
  excludeFromSearch?(uri: string, api: HostApi): boolean;
  /**
   * Por qué este archivo no se puede editar en un refactor (rename), o undefined si sí se puede.
   * Devuelve el motivo y no un booleano porque el aviso lo escribe quien sabe: el núcleo nombra lo
   * de Visual FoxPro (una clase VCX, un archivo leído solo por encabezados) y el plugin lo suyo.
   * El texto se usa tal cual en un aviso, en plural y en minúscula: "código generado", "un stub".
   */
  readOnly?(uri: string, api: HostApi): string | undefined;
  /**
   * Ítems de completion que el núcleo no puede conocer: globales del framework, archivos generados.
   * Se suman a los del núcleo (locales, miembros, procedimientos, tipos), con el mismo `add` que respeta
   * el tope y los duplicados. El orden es por `sortText`: 1 locales, 2 miembros, 3 globales,
   * 4 clases y tipos tras `as`, 5 procedimientos, 6 funciones nativas.
   */
  completionItems?(word: CompletionWord, ctx: CursorContext, api: HostApi): CompletionItem[] | undefined;
  /**
   * Completion dentro de un string literal, por ejemplo los nombres que una fábrica puede resolver.
   * Es el espejo de `stringResolvers`, que hace lo mismo para ir a la definición.
   */
  stringCompletion?(call: StringCallContext, ctx: CursorContext, api: HostApi): CompletionList | undefined;
  /**
   * Texto extra para el CodeLens de una clase, por ejemplo cómo la crea una fábrica. Se suma a lo
   * que pone el núcleo (subclases y overrides). Misma forma que `hover`.
   */
  codeLens?(cls: ClassEntry, api: HostApi): string[] | undefined;
  /** Formato de las plantillas al escribir `function`, `define class`, etc. */
  templateStyle?(api: HostApi): TemplateStyle | undefined;
  onParsed?(file: ParsedFile, api: HostApi): void;
}

/** Cómo se escriben las plantillas de código: lo propio de cada framework. */
export interface TemplateStyle {
  /** Línea separadora antes de cada método, sin el salto final. Vacío: no se pone. */
  separator?: string;
  /** Indentación de los miembros dentro de una clase. */
  indent?: string;
}
