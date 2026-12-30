/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

import * as path from 'path';
import {
  ErrorCodes,
  ResponseError,
  type CancellationToken,
  type Connection,
  type InitializeResult,
  type ProgressToken,
  type ServerCapabilities,
} from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { CodeAction, Diagnostic } from 'vscode-languageserver-types';
import { ParseDiagnostic, ParsedFile } from './model';
import { FileEntry, LayerInfo, SymbolIndex } from './index/symbolIndex';
import { headersOnlyMatcher, parseFile, ParseCache, scanRoots, ScanOptions } from './index/workspaceScanner';
import { DEFAULT_CALL_NAMES, parsePrg } from './parser/prgParser';
import type { HostApi, RootSpec, VfpPlugin } from './plugin';
import { buildCursorContext, CursorContext, Resolver } from './features/resolve';
import { hoverMarkdown } from './features/hover';
import { signatureHelp } from './features/signatureHelp';
import {
  definitionWithLocals,
  documentSymbols,
  implementationLocations,
  typeDefinitionLocations,
  declarationLocations,
  prepareTypeHierarchy,
  subtypes,
  supertypes,
  workspaceSymbols,
} from './features/navigation';
import { documentLinks } from './features/documentLinks';
import { findReferences } from './features/references';
import { documentHighlights } from './features/documentHighlight';
import { incomingCalls, outgoingCalls, prepareCallHierarchy } from './features/callHierarchy';
import { inlayHints } from './features/inlayHints';
import { codeLenses, SHOW_LOCATIONS_COMMAND } from './features/codeLens';
import { foldingRanges } from './features/folding';
import { prepareRename, readOnlyReason, renameEdits, renameWarning, RenameError } from './features/rename';
import { DEFAULT_MAX_METHOD_LINES, LONG_METHOD, longMethodDiagnostics } from './features/methodLength';
import { DEEP_NESTING, DEFAULT_MAX_NESTING, deepNestingDiagnostics } from './features/nesting';
import { selectionRanges } from './features/selectionRange';
import { nativeSignature } from './data/nativeFunctions';
import { completion, resolveCompletionItem } from './features/completion';
import { noteCodeActions, noteDiagnostics, reclassifyNoteDiagnostics, type NoteSettings } from './features/noteDiagnostics';
import { addLocalFix, removeSemicolonFix, toLspDiagnostic, type RuleContext } from './features/diagnostics';
import { CORE_RULES, RuleRegistry, settingAt } from './features/rules';
import { DEFAULT_SUPPRESS_PREFIX, suppressFix, suppressionsOf } from './features/suppressions';
import { deprecatedUseDiagnostics } from './features/deprecatedUses';
import { removeLocalFix, unusedLocalDiagnostics } from './features/unusedLocals';
import { argumentDiagnostics } from './features/argumentTypes';
import { undeclaredVariableDiagnostics } from './features/undeclaredVariables';
import { encodeTokens, semanticTokens, SEMANTIC_TOKEN_MODIFIERS, SEMANTIC_TOKEN_TYPES, tokensDelta } from './features/semanticTokens';
import { readPrg, splitLines } from './text/encoding';
import { formatMs, readTraceMode, TraceMode, Tracer } from './trace';
import { normalizePath, normalizeUri, uriToPath } from './uri';

export interface CoreSettings {
  extraRoots: string[];
  downstreamRoots: string[];
  exclude: string[];
  headersOnly: string[];
  maxFileSizeKB: number;
  fallbackComments: boolean;
  documentSymbols: boolean;
  /** Colorear por significado encima de la gramática TextMate. */
  semanticTokens: boolean;
  /** Incluir en Find References los usos de receptor desconocido, al final de la lista. */
  referencesIncludeHeuristic: boolean;
  /** Tipo deducido al final del lado izquierdo de una asignación. */
  inlayHintTypes: boolean;
  /** Nombre del parámetro antes de cada argumento. */
  inlayHintParameterNames: boolean;
  /** CodeLens de subclases y overrides. */
  codeLens: boolean;
  /**
   * Categorías válidas al principio de un `NOTE`, y de la plantilla `funcnote`. Si se exige una, y las
   * demás reglas de la convención, lo dice el registro de reglas (P3.2), no esto.
   */
  noteCategories: string[];
  /** Traza de tiempos en el canal de log del servidor. */
  trace: TraceMode;
}

export interface HostOptions {
  plugins?: VfpPlugin[];
  /** Sección de configuración del núcleo (por defecto `vfp`). */
  configSection?: string;
  /** Prefijo de requests propios (`<prefix>/reindex`, `<prefix>/status`). */
  requestPrefix?: string;
  name?: string;
  diagnosticSource?: string;
  /**
   * URL del README de esta distribución, para que el código de cada aviso sea un link a su regla.
   * Sin ella no se emite `codeDescription`.
   */
  docBaseUrl?: string;
  /**
   * Prefijos que valen en los comentarios de supresión (`* <prefijo>-disable-next-line T1`). El del
   * núcleo, `vfp`, vale siempre; el primero de la lista es el que escriben los quick fixes.
   */
  suppressPrefixes?: string[];
}

/** El README del núcleo. Una distribución que lo incluya pasa el suyo en `docBaseUrl`. */
const DEFAULT_DOC_URL = 'https://github.com/IronJohnJR/Asistente-vfp/blob/main/README.md';

/** Lo que devuelve «Analizar workspace». */
export interface AnalyzeResult {
  files: number;
  diagnostics: number;
  /** Los que el índice no parsea enteros, o que no se pudieron leer. */
  skipped: number;
  ms: number;
  /** El usuario lo cortó: lo ya publicado queda, el resto no se analizó. */
  cancelled: boolean;
}

/** Lo que el cliente manda en `<prefijo>/analyze` para ver el avance y poder cortarlo. */
export interface AnalyzeOptions {
  /** Token de progreso creado por el cliente; sin él no se informa avance. */
  workDoneToken?: ProgressToken;
  /** Token de cancelación de la request. */
  token?: CancellationToken;
}

export const WORKSPACE_LAYER: LayerInfo = { id: 'workspace', label: 'Workspace', priority: 0, role: 'source', quality: 'fuente' };

/**
 * Capa de la carpeta `i` del workspace, con el proyecto activo en la posición 0: el activo tiene prioridad 0 y
 * los proyectos referenciados 1 (todos antes de `extraRoots`, fuentes de solución, .symbols y stubs).
 */
export function workspaceLayer(folder: string, i: number): LayerInfo {
  return { ...WORKSPACE_LAYER, id: `workspace:${i}`, label: path.basename(folder) || 'Workspace', priority: i === 0 ? 0 : 1 };
}

/**
 * Proyecto activo: la carpeta que está en el directorio del `.code-workspace` (la entrada `"path": "."`).
 * Sin `.code-workspace` (una carpeta abierta sola) es la primera. Si ninguna coincide, la primera, con aviso.
 */
export function activeFolderIndex(folders: string[], workspaceFile: string | undefined): { index: number; note?: string } {
  if (folders.length === 0) return { index: 0 };
  if (!workspaceFile || /^untitled:/i.test(workspaceFile)) return { index: 0 };
  const dir = normalizePath(path.dirname(workspaceFile)).toLowerCase();
  const i = folders.findIndex((f) => normalizePath(f).toLowerCase() === dir);
  if (i >= 0) return { index: i, note: `Proyecto activo: ${folders[i]}` };
  return {
    index: 0,
    note: `Ninguna carpeta del workspace está en ${path.dirname(workspaceFile)} ("path": "."). Se toma ${folders[0]} como proyecto activo.`,
  };
}

function readCoreSettings(raw: Record<string, unknown> | undefined): CoreSettings {
  // Acepta tanto claves planas ("index.headersOnly") como anidadas; lo mismo que usa el registro.
  const get = <T>(key: string, def: T): T => settingAt(raw, key, def);
  return {
    extraRoots: get('extraRoots', [] as string[]),
    downstreamRoots: get('downstreamRoots', [] as string[]),
    exclude: get('exclude', ['**/node_modules/**', '**/.git/**', '**/bin/**', '**/obj/**']),
    headersOnly: get('index.headersOnly', ['**/*Generated*/**']),
    maxFileSizeKB: get('index.maxFileSizeKB', 512),
    fallbackComments: get('docstring.fallbackComments', true),
    documentSymbols: get('features.documentSymbols', true),
    semanticTokens: get('semanticTokens.enabled', true),
    referencesIncludeHeuristic: get('references.includeHeuristic', true),
    inlayHintTypes: get('inlayHints.types', true),
    inlayHintParameterNames: get('inlayHints.parameterNames', false),
    codeLens: get('codeLens.enabled', true),
    noteCategories: get('note.categories', [] as string[]),
    trace: readTraceMode(get('trace', 'off')),
  };
}

export class LspHost {
  readonly index = new SymbolIndex();
  /** Las reglas de este host: las del núcleo, más las que sumen los plugins al registrarse. */
  readonly rules = new RuleRegistry(CORE_RULES);
  readonly resolver: Resolver;
  readonly api: HostApi;
  readonly tracer: Tracer;
  private readonly plugins: VfpPlugin[];
  private readonly section: string;
  private readonly prefix: string;
  private readonly source: string;
  private readonly ruleContext: RuleContext;
  /** Prefijos de las directivas de supresión; el primero es el que escribe el quick fix. */
  private readonly suppressPrefixes: string[];
  /**
   * Lo que publicó «Analizar workspace» (P3.5), por archivo. Se guarda para poder devolverlo cuando
   * alguien abre uno de esos archivos y lo cierra: sin esto, cerrar un archivo le vacía los avisos y
   * el panel va perdiendo filas sin que nadie lo haya pedido.
   */
  private readonly analyzed = new Map<string, Diagnostic[]>();
  private documents = new Map<string, TextDocument>();
  private parsedByVersion = new Map<string, { version: number; parsed: ParsedFile }>();
  /** Último resultado de `semanticTokens/full` por documento, para responder `/full/delta`. */
  private tokensByUri = new Map<string, { resultId: string; data: number[] }>();
  private tokensResultId = 0;
  /** Matcher de `index.headersOnly`, armado al primer uso y descartado al cambiar la configuración. */
  private headersGlob: ((relPath: string) => boolean) | undefined;
  private pending = new Map<string, NodeJS.Timeout>();
  private workspaceFolders: string[] = [];
  private storagePath: string | undefined;
  /** El cliente sabe mostrar cambios a confirmar en la vista previa del rename. */
  private changeAnnotations = false;
  private rawSettings: Record<string, unknown> = {};
  private settings: CoreSettings = readCoreSettings(undefined);
  private roots: RootSpec[] = [];
  private indexing: Promise<void> | undefined;
  private indexGeneration = 0;
  private cache: ParseCache | undefined;
  /** Aviso sobre cómo se eligió el proyecto activo (se registra en el primer indexado). */
  private activeNote: string | undefined;

  constructor(
    readonly connection: Connection,
    options: HostOptions = {},
  ) {
    this.plugins = options.plugins ?? [];
    this.section = options.configSection ?? 'vfp';
    this.prefix = options.requestPrefix ?? 'asistenteVfp';
    this.source = options.diagnosticSource ?? 'Asistente VFP';
    this.ruleContext = { rules: this.rules, docBaseUrl: options.docBaseUrl ?? DEFAULT_DOC_URL };
    // El prefijo del núcleo vale siempre, además del que traiga la distribución.
    this.suppressPrefixes = [...new Set([...(options.suppressPrefixes ?? []), DEFAULT_SUPPRESS_PREFIX])];
    this.resolver = new Resolver(this.index, () => this.plugins, () => this.api);
    this.tracer = new Tracer((m) => connection.console.log(m));
    this.api = {
      connection,
      index: this.index,
      resolver: this.resolver,
      rules: this.rules,
      plugins: () => this.plugins,
      settings: () => this.rawSettings,
      workspaceRoots: () => this.workspaceFolders,
      getText: (uri) => this.getText(uri),
      cursorContext: (uri, pos) => this.cursorContext(uri, pos),
      log: (m) => connection.console.log(m),
      reindex: () => this.reindex(),
      tracer: this.tracer,
      traced: (label, fn) => this.tracer.handler(label, fn),
    };
  }

  get coreSettings(): CoreSettings {
    return this.settings;
  }

  private callNames(): string[] {
    return [...DEFAULT_CALL_NAMES, ...this.plugins.flatMap((p) => p.callNames ?? [])];
  }

  layerFor(filePath: string): LayerInfo {
    const norm = normalizePath(filePath).toLowerCase();
    let best: RootSpec | undefined;
    for (const r of this.roots) {
      const rp = normalizePath(r.path).toLowerCase();
      if (norm.startsWith(rp + path.sep) || norm === rp) {
        if (!best || rp.length > normalizePath(best.path).length) best = r;
      }
    }
    return best?.layer ?? WORKSPACE_LAYER;
  }

  private capabilities(): ServerCapabilities {
    let caps: ServerCapabilities = {
      textDocumentSync: { openClose: true, change: 2 },
      hoverProvider: true,
      definitionProvider: true,
      implementationProvider: true,
      typeDefinitionProvider: true,
      declarationProvider: true,
      typeHierarchyProvider: true,
      documentSymbolProvider: true,
      workspaceSymbolProvider: true,
      signatureHelpProvider: { triggerCharacters: ['(', ','], retriggerCharacters: [')'] },
      codeActionProvider: { codeActionKinds: ['quickfix'] },
      documentLinkProvider: {},
      referencesProvider: true,
      documentHighlightProvider: true,
      callHierarchyProvider: true,
      completionProvider: { triggerCharacters: ['.', '"', "'", '['], resolveProvider: true },
      inlayHintProvider: true,
      codeLensProvider: { resolveProvider: false },
      foldingRangeProvider: true,
      selectionRangeProvider: true,
      renameProvider: { prepareProvider: true },
    };
    // Siempre se anuncia: al inicializar todavía no llegó la configuración del cliente. Si está
    // apagada, los handlers devuelven vacío (igual que `documentSymbols`).
    caps.semanticTokensProvider = {
      legend: { tokenTypes: [...SEMANTIC_TOKEN_TYPES], tokenModifiers: [...SEMANTIC_TOKEN_MODIFIERS] },
      full: { delta: true },
      range: true,
    };
    for (const p of this.plugins) caps = { ...caps, ...(p.capabilities?.() ?? {}) };
    return caps;
  }

  start(): void {
    const c = this.connection;
    // Envoltorio único de los handlers: con `trace: "off"` no toma el tiempo.
    const t = <A extends unknown[], R>(label: string, fn: (...args: A) => R): ((...args: A) => R) => this.tracer.handler(label, fn);
    c.onInitialize((params): InitializeResult => {
      const folders = (params.workspaceFolders ?? []).map((f) => uriToPath(f.uri));
      if (folders.length === 0 && params.rootUri) folders.push(uriToPath(params.rootUri));
      const init = params.initializationOptions as { storagePath?: string; workspaceFile?: string } | undefined;
      this.storagePath = init?.storagePath;
      const active = activeFolderIndex(folders, init?.workspaceFile);
      this.activeNote = active.note;
      // El proyecto activo va primero: lo usan las prioridades de capa, las soluciones y los generados.
      this.workspaceFolders = active.index > 0 ? [folders[active.index], ...folders.filter((_, i) => i !== active.index)] : folders;
      // Sin esto, el cliente no sabe mostrar los cambios «a confirmar» del rename.
      this.changeAnnotations = !!params.capabilities?.workspace?.workspaceEdit?.changeAnnotationSupport;
      return { capabilities: this.capabilities() };
    });
    c.onInitialized(async () => {
      await this.loadSettings();
      c.onDidChangeConfiguration(async () => {
        const before = this.settingsKey();
        await this.loadSettings();
        if (this.settingsKey() !== before) await this.reindex();
      });
      void this.reindex();
    });

    c.onDidOpenTextDocument((p) => {
      const uri = normalizeUri(p.textDocument.uri);
      this.documents.set(uri, TextDocument.create(uri, p.textDocument.languageId, p.textDocument.version, p.textDocument.text));
      this.schedule(uri, 0);
    });
    c.onDidChangeTextDocument((p) => {
      const uri = normalizeUri(p.textDocument.uri);
      const doc = this.documents.get(uri);
      if (!doc) return;
      this.documents.set(uri, TextDocument.update(doc, p.contentChanges, p.textDocument.version));
      this.schedule(uri, 300);
    });
    c.onDidCloseTextDocument(async (p) => {
      const uri = normalizeUri(p.textDocument.uri);
      this.documents.delete(uri);
      this.tokensByUri.delete(uri);
      this.parsedByVersion.delete(uri);
      // Si el workspace está analizado, el archivo conserva lo que dijo el análisis.
      c.sendDiagnostics({ uri: p.textDocument.uri, diagnostics: this.analyzed.get(normalizeUri(p.textDocument.uri)) ?? [] });
      if (uri.startsWith('file:')) await this.refreshFromDisk(uri);
    });
    c.onDidChangeWatchedFiles(async (p) => {
      for (const ch of p.changes) {
        const uri = normalizeUri(ch.uri);
        if (!/\.prg$/i.test(uri)) continue;
        if (ch.type === 3) this.index.remove(uri);
        else if (!this.documents.has(uri)) await this.refreshFromDisk(uri);
      }
    });

    c.onHover(
      t('hover', async (p) => {
        const ctx = await this.cursorContext(p.textDocument.uri, p.position);
        if (!ctx) return null;
        const target = this.resolver.resolveAt(ctx);
        if (!target || target.kind === 'none') return null;
        const extra = this.plugins.flatMap((pl) => pl.hover?.(target, ctx, this.api) ?? []);
        const value = hoverMarkdown(this.index, target, extra);
        return value ? { contents: { kind: 'markdown', value }, range: target.range } : null;
      }),
    );
    c.onDefinition(
      t('definition', async (p) => {
        const ctx = await this.cursorContext(p.textDocument.uri, p.position);
        if (!ctx) return [];
        return definitionWithLocals(this.resolver.resolveAt(ctx), ctx);
      }),
    );
    c.onImplementation(
      t('implementation', async (p) => {
        const ctx = await this.cursorContext(p.textDocument.uri, p.position);
        if (!ctx) return [];
        return implementationLocations(this.index, this.resolver.resolveAt(ctx));
      }),
    );
    c.onDeclaration(
      t('declaration', async (p) => {
        const ctx = await this.cursorContext(p.textDocument.uri, p.position);
        if (!ctx) return [];
        return declarationLocations(this.resolver.resolveAt(ctx), ctx);
      }),
    );
    c.onTypeDefinition(
      t('typeDefinition', async (p) => {
        const ctx = await this.cursorContext(p.textDocument.uri, p.position);
        if (!ctx) return [];
        return typeDefinitionLocations(this.index, this.resolver.typeAt(ctx), ctx);
      }),
    );
    c.onSignatureHelp(
      t('signatureHelp', async (p) => {
        const ctx = await this.cursorContext(p.textDocument.uri, p.position);
        if (!ctx) return null;
        const fallback = (callee: string, hasReceiver: boolean) => {
          for (const pl of this.plugins) {
            const s = pl.signatureFallback?.(callee, hasReceiver);
            if (s?.length) return s;
          }
          return nativeSignature(callee, hasReceiver);
        };
        return signatureHelp(this.index, this.resolver, ctx, fallback) ?? null;
      }),
    );
    c.onDocumentSymbol(
      t('documentSymbol', async (p) => {
        if (this.settings.documentSymbols === false) return [];
        const parsed = await this.parsedFor(normalizeUri(p.textDocument.uri));
        return parsed ? documentSymbols(parsed) : [];
      }),
    );
    c.onWorkspaceSymbol(t('workspaceSymbol', (p) => workspaceSymbols(this.index, p.query)));
    c.onDocumentLinks(
      t('documentLink', async (p) => {
        // El archivo entero: el contexto se arma igual, con el cursor al principio.
        const ctx = await this.cursorContext(p.textDocument.uri, { line: 0, character: 0 });
        return ctx ? documentLinks(ctx, this.index) : [];
      }),
    );
    c.onReferences(
      t('references', async (p) => {
        const ctx = await this.cursorContext(p.textDocument.uri, p.position);
        if (!ctx) return [];
        const target = this.resolver.resolveAt(ctx);
        if (!target) return [];
        const r = await findReferences(target, this.api, p.context.includeDeclaration, { includeHeuristic: this.settings.referencesIncludeHeuristic });
        return [...r.exact, ...r.heuristic];
      }),
    );
    c.onDocumentHighlight(
      t('documentHighlight', async (p) => {
        const ctx = await this.cursorContext(p.textDocument.uri, p.position);
        return ctx ? documentHighlights(ctx, this.api) : [];
      }),
    );
    c.languages.callHierarchy.onPrepare(
      t('callHierarchy/prepare', async (p) => {
        const ctx = await this.cursorContext(p.textDocument.uri, p.position);
        return ctx ? prepareCallHierarchy(ctx, this.api) : [];
      }),
    );
    c.languages.callHierarchy.onIncomingCalls(t('callHierarchy/incoming', (p) => incomingCalls(p.item, this.api)));
    c.languages.callHierarchy.onOutgoingCalls(t('callHierarchy/outgoing', (p) => outgoingCalls(p.item, this.api)));
    c.onCompletion(
      t('completion', async (p) => {
        const ctx = await this.cursorContext(p.textDocument.uri, p.position);
        return ctx ? completion(ctx, { noteCategories: this.settings.noteCategories }, this.api) : { isIncomplete: false, items: [] };
      }),
    );
    // La doc (NOTE) se arma recién para el ítem que el usuario mira: la lista puede traer cientos.
    c.onCompletionResolve(t('completionItem/resolve', (item) => resolveCompletionItem(item, this.api)));
    c.languages.inlayHint.on(
      t('inlayHint', async (p) => {
        const ctx = await this.cursorContext(p.textDocument.uri, p.range.start);
        if (!ctx) return [];
        return inlayHints(ctx, p.range, { types: this.settings.inlayHintTypes, parameterNames: this.settings.inlayHintParameterNames }, this.api);
      }),
    );
    // Plegado y selección por estructura (E2.4). Un archivo que el índice no parsea entero no
    // recibe rangos: VS Code sigue plegando por indentación, igual que se decidió para el coloreo.
    c.onFoldingRanges(
      t('foldingRange', async (p) => {
        const ctx = await this.estructuraContext(p.textDocument.uri);
        return ctx ? foldingRanges(ctx) : [];
      }),
    );
    c.onSelectionRanges(
      t('selectionRange', async (p) => {
        const ctx = await this.estructuraContext(p.textDocument.uri);
        if (!ctx) return [];
        return selectionRanges(ctx, p.positions, foldingRanges(ctx));
      }),
    );
    // Rename: locales y parámetros dentro de su método (P1.7), métodos y propiedades en toda la
    // familia (P1.8). Lo que no se puede cambiar completo se rechaza con un mensaje, que es lo que
    // el cliente muestra.
    c.onPrepareRename(
      t('prepareRename', async (p) => {
        const ctx = await this.cursorContext(p.textDocument.uri, p.position);
        if (!ctx) return null;
        try {
          return prepareRename(ctx, this.api);
        } catch (e) {
          return new ResponseError(ErrorCodes.InvalidRequest, (e as Error).message);
        }
      }),
    );
    c.onRenameRequest(
      t('rename', async (p) => {
        const ctx = await this.cursorContext(p.textDocument.uri, p.position);
        if (!ctx) return null;
        try {
          const r = await renameEdits(ctx, p.newName, this.api, { annotations: this.changeAnnotations });
          // El protocolo no tiene dónde poner avisos en la respuesta, así que van aparte: lo que el
          // rename encontró y no tocó (generados, stubs, VCX) y los repos consumidores sin abrir.
          const aviso = renameWarning(r, this.settings.downstreamRoots.length === 0);
          if (aviso) c.window.showWarningMessage(aviso);
          return r.edit;
        } catch (e) {
          if (e instanceof RenameError) return new ResponseError(ErrorCodes.InvalidRequest, e.message);
          throw e;
        }
      }),
    );
    c.onCodeLens(
      t('codeLens', async (p) => {
        if (!this.settings.codeLens) return [];
        const parsed = await this.parsedFor(normalizeUri(p.textDocument.uri));
        return parsed ? codeLenses(parsed, this.api, `${this.prefix}.showLocations`) : [];
      }),
    );
    // Semantic tokens (E2.3). `/range` es lo que pide el editor para lo visible: es el camino caliente.
    c.languages.semanticTokens.on(
      t('semanticTokens/full', async (p) => {
        const data = await this.encodedTokens(p.textDocument.uri);
        if (!data) return { data: [] };
        const resultId = String(++this.tokensResultId);
        this.tokensByUri.set(normalizeUri(p.textDocument.uri), { resultId, data });
        return { resultId, data };
      }),
    );
    c.languages.semanticTokens.onDelta(
      t('semanticTokens/delta', async (p) => {
        const uri = normalizeUri(p.textDocument.uri);
        const data = await this.encodedTokens(uri);
        if (!data) return { data: [] };
        const previous = this.tokensByUri.get(uri);
        const resultId = String(++this.tokensResultId);
        this.tokensByUri.set(uri, { resultId, data });
        // Sin el resultado anterior que cita el cliente no hay contra qué diferenciar: va completo.
        if (!previous || previous.resultId !== p.previousResultId) return { resultId, data };
        return { resultId, edits: tokensDelta(previous.data, data) };
      }),
    );
    c.languages.semanticTokens.onRange(
      t('semanticTokens/range', async (p) => {
        const data = await this.encodedTokens(p.textDocument.uri, p.range);
        return { data: data ?? [] };
      }),
    );
    c.languages.typeHierarchy.onPrepare(
      t('typeHierarchy/prepare', async (p) => {
        const ctx = await this.cursorContext(p.textDocument.uri, p.position);
        if (!ctx) return null;
        const items = prepareTypeHierarchy(this.resolver, ctx);
        return items.length ? items : null;
      }),
    );
    c.languages.typeHierarchy.onSupertypes(t('typeHierarchy/supertypes', (p) => supertypes(this.index, p.item)));
    c.languages.typeHierarchy.onSubtypes(t('typeHierarchy/subtypes', (p) => subtypes(this.index, p.item)));
    c.onCodeAction(
      t('codeAction', async (p) => {
        const uri = normalizeUri(p.textDocument.uri);
        const actions: CodeAction[] = [];
        const text = await this.getText(uri);
        const lines = text ? splitLines(text) : [];
        for (const d of p.context.diagnostics) {
          const fix = removeSemicolonFix(p.textDocument.uri, d, lines[d.range.start.line] ?? '');
          if (fix) actions.push(fix);
          const local = addLocalFix(p.textDocument.uri, d, text?.includes('\r\n') ? '\r\n' : '\n');
          if (local) actions.push(local);
          const callar = suppressFix(p.textDocument.uri, d, lines, this.suppressPrefixes[0], text?.includes('\r\n') ? '\r\n' : '\n');
          if (callar) actions.push(callar);
          const quitar = removeLocalFix(p.textDocument.uri, d, lines);
          if (quitar) actions.push(quitar);
        }
        if (text !== undefined) {
          const ctx = await this.cursorContext(uri, p.range.start);
          actions.push(...noteCodeActions(p.textDocument.uri, p.context.diagnostics, p.range, text, ctx, this.noteSettings()));
        }
        for (const pl of this.plugins) {
          if (pl.codeActions) actions.push(...(await pl.codeActions(p.textDocument.uri, p.context.diagnostics, p.range, this.api)));
        }
        return actions;
      }),
    );
    c.onRequest(`${this.prefix}/reindex`, async () => {
      await this.reindex();
      return { files: this.index.fileCount };
    });
    c.onRequest(`${this.prefix}/analyze`, (params: { workDoneToken?: ProgressToken } | undefined, token: CancellationToken) =>
      this.analyzeWorkspace({ workDoneToken: params?.workDoneToken, token }),
    );
    c.onRequest(`${this.prefix}/clearDiagnostics`, () => ({ files: this.clearAnalysis() }));
    c.onRequest(`${this.prefix}/status`, () => ({
      files: this.index.fileCount,
      classes: this.index.classNames().length,
      roots: this.roots.map((r) => ({ path: r.path, layer: r.layer.label, role: r.layer.role })),
    }));

    for (const p of this.plugins) p.register?.(this.api);
    c.listen();
  }

  private async loadSettings(): Promise<void> {
    const sections = [this.section, ...this.plugins.flatMap((p) => p.configSections ?? [])];
    try {
      const values = (await this.connection.workspace.getConfiguration(sections.map((s) => ({ section: s })))) as unknown[];
      const raw: Record<string, unknown> = {};
      sections.forEach((s, i) => (raw[s] = values[i] ?? {}));
      this.rawSettings = raw;
    } catch {
      this.rawSettings = {};
    }
    const seccion = this.rawSettings[this.section] as Record<string, unknown> | undefined;
    this.settings = readCoreSettings(seccion);
    // Las severidades por regla (P3.2). Los plugins ya registraron las suyas: `register` corre al
    // armar la conexión, antes del primer `loadSettings`.
    this.rules.configure(seccion, (m) => this.connection.console.log(m));
    this.headersGlob = undefined;
    this.tracer.setMode(this.settings.trace);
  }

  /**
   * Las reglas de `NOTE` que hay que correr, según el registro. `noteDiagnostics` las recibe como
   * booleanos porque no sabe de severidades: quién está encendida se decide acá.
   */
  private noteSettings(): NoteSettings {
    return {
      categories: this.settings.noteCategories,
      requireCategory: !this.rules.isOff('N1'),
      checkAscii: !this.rules.isOff('N5'),
      requireOnPublicMethods: !this.rules.isOff('N6'),
    };
  }

  /** Configuración que, al cambiar, obliga a reindexar. La traza no: solo enciende el cronómetro. */
  private settingsKey(): string {
    return JSON.stringify(this.rawSettings, (k, v) => (k === 'trace' ? undefined : v));
  }

  private resolveRootPath(p: string): string {
    if (path.isAbsolute(p)) return normalizePath(p);
    const base = this.workspaceFolders[0] ?? process.cwd();
    return normalizePath(path.resolve(base, p));
  }

  private async computeRoots(): Promise<RootSpec[]> {
    if (this.activeNote) {
      this.connection.console.log(this.activeNote);
      this.activeNote = undefined;
    }
    const roots: RootSpec[] = this.workspaceFolders.map((f, i) => ({ path: normalizePath(f), layer: workspaceLayer(f, i) }));
    this.settings.extraRoots.forEach((r, i) => {
      const p = this.resolveRootPath(r);
      roots.push({ path: p, layer: { id: `extra:${i}`, label: path.basename(p), priority: 10 + i, role: 'source', quality: 'fuente' } });
    });
    for (const pl of this.plugins) {
      if (pl.roots) roots.push(...(await pl.roots(this.api)));
    }
    this.settings.downstreamRoots.forEach((r, i) => {
      const p = this.resolveRootPath(r);
      roots.push({
        path: p,
        layer: { id: `downstream:${i}`, label: `${path.basename(p)} (consumidor)`, priority: 1000 + i, role: 'downstream', quality: 'fuente' },
      });
    });
    // Sin duplicados: la primera aparición manda.
    const seen = new Set<string>();
    return roots.filter((r) => {
      const k = r.path.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  private scanOptions(): ScanOptions {
    return {
      exclude: this.settings.exclude,
      // Los `.h` solo se registran por nombre, para los links de `#INCLUDE`.
      auxExtensions: ['h'],
      headersOnly: this.settings.headersOnly,
      maxFileSizeKB: this.settings.maxFileSizeKB,
      callNames: this.callNames(),
      fallbackComments: this.settings.fallbackComments,
      parseHint: (p) => this.parseHint(p),
      cache: this.cache,
    };
  }

  /**
   * Barra de progreso que no bloquea. Pedirle el token al cliente (`window/workDoneProgress/create`) es un
   * ida y vuelta que en el arranque puede tardar segundos, porque VS Code está activando extensiones: era
   * casi la mitad del arranque (H7). Acá se pide sin esperarlo y el trabajo empieza enseguida; la barra se
   * muestra solo si el trabajo supera `delayMs`, así que un reindexado corto ya no la hace parpadear.
   * Si el cliente no contesta o falla, no hay barra y el indexado sigue igual.
   */
  private lazyProgress(title: string, message: string, delayMs = 2500): { report(percentage: number, message: string): void; done(): void } {
    let bar: { begin: Function; report: Function; done: Function } | undefined;
    let shown = false;
    let ended = false;
    let last = { percentage: 0, message };
    const started = Date.now();
    const show = (): void => {
      if (!bar || shown || ended || Date.now() - started < delayMs) return;
      shown = true;
      bar.begin(title, last.percentage, last.message, false);
    };
    // Por temporizador, no solo con cada aviso de avance: así también aparece en un tramo largo y callado.
    const timer = setTimeout(show, delayMs);
    timer.unref?.();
    const ready = this.connection.window.createWorkDoneProgress().then(
      (p) => {
        bar = p as unknown as typeof bar;
        const esperado = Date.now() - started;
        if (esperado >= 500) this.tracer.log(`workDoneProgress ${(esperado / 1000).toFixed(1)} s — el cliente tardó en crear la barra`);
        show();
      },
      () => undefined,
    );
    return {
      report: (percentage, msg) => {
        last = { percentage, message: msg };
        show();
        if (shown) bar!.report(percentage, msg);
      },
      done: () => {
        ended = true;
        clearTimeout(timer);
        // Se cierra siempre, aunque nunca se haya mostrado: el token queda registrado hasta el `end`.
        void ready.then(() => bar?.done());
      },
    };
  }

  async reindex(): Promise<void> {
    // Lo que publicó el análisis quedó viejo: los símbolos cambian y los avisos con ellos.
    this.clearAnalysis();
    const generation = ++this.indexGeneration;
    const run = async (): Promise<void> => {
      const startedAll = Date.now();
      // Etapas del arranque, para la traza: con `trace: "off"` no se arma nada.
      const etapas: string[] = [];
      let marca = startedAll;
      const etapa = (nombre: string): void => {
        if (!this.tracer.timing) return;
        const ahora = Date.now();
        etapas.push(`${nombre} ${((ahora - marca) / 1000).toFixed(1)} s`);
        marca = ahora;
      };
      this.roots = await this.computeRoots();
      etapa('raíces');
      const cacheKey = JSON.stringify({ calls: this.callNames().sort(), fb: this.settings.fallbackComments });
      const cache = (this.cache = new ParseCache(this.storagePath ? path.join(this.storagePath, 'index-cache.json') : undefined, cacheKey));
      await cache.load();
      etapa('cache');
      const progress = this.lazyProgress('Asistente VFP', 'Indexando fuentes…');
      const started = Date.now();
      this.index.clear();
      const total = await scanRoots(this.roots, this.index, {
        ...this.scanOptions(),
        isCancelled: () => generation !== this.indexGeneration,
        onProgress: (done, tot) => progress.report(Math.round((done / Math.max(tot, 1)) * 100), `${done}/${tot} archivos`),
      });
      if (generation !== this.indexGeneration) {
        progress.done();
        return;
      }
      etapa('escaneo');
      // Lo que no pasó por la cache lo salteó `parseHint` (por ejemplo los generados) o era ilegible.
      const desdeCache = cache.hits;
      const parseados = cache.misses;
      // Los documentos abiertos mandan sobre el disco.
      for (const uri of this.documents.keys()) this.reparseOpen(uri);
      for (const pl of this.plugins) {
        if (pl.afterIndex) {
          progress.report(100, `Cargando índices de ${pl.id}…`);
          try {
            await pl.afterIndex(this.api);
          } catch (e) {
            this.connection.console.error(`${pl.id}: ${(e as Error).message}`);
          }
        }
      }
      progress.done();
      this.connection.console.log(
        `Indexados ${total} archivos .prg en ${((Date.now() - started) / 1000).toFixed(1)} s (${this.index.classNames().length} clases).`,
      );
      if (this.tracer.timing) {
        etapa('afterIndex');
        const rss = Math.round(process.memoryUsage().rss / (1024 * 1024));
        const salteados = total - desdeCache - parseados;
        this.tracer.log(
          `index ${((Date.now() - startedAll) / 1000).toFixed(1)} s — ${total} .prg: ${desdeCache} desde cache, ${parseados} parseados, ` +
            `${salteados} salteados · ${etapas.join(', ')} · rss ${rss} MB`,
        );
      }
      for (const uri of this.documents.keys()) this.publishDiagnostics(uri);
      await cache.save().catch((e: Error) => this.connection.console.error(e.message));
    };
    this.indexing = run();
    await this.indexing;
  }

  private schedule(uri: string, delay: number): void {
    const t = this.pending.get(uri);
    if (t) clearTimeout(t);
    this.pending.set(
      uri,
      setTimeout(() => {
        this.pending.delete(uri);
        this.reparseOpen(uri);
        this.publishDiagnostics(uri);
      }, delay),
    );
  }

  private parseText(uri: string, text: string): ParsedFile {
    // Un documento abierto se parsea completo (aunque esté en una carpeta de "solo encabezados"),
    // salvo que sea enorme.
    const headersOnly = text.length > this.settings.maxFileSizeKB * 1024 * 4;
    return parsePrg(text, uri, {
      headersOnly,
      callNames: this.callNames(),
      fallbackComments: this.settings.fallbackComments,
    });
  }

  private reparseOpen(uri: string): ParsedFile | undefined {
    const doc = this.documents.get(uri);
    if (!doc) return undefined;
    const parsed = this.parsedFor(uri, true) as ParsedFile;
    this.index.upsert({ uri, parsed, layer: this.layerFor(uriToPath(uri)) });
    for (const pl of this.plugins) pl.onParsed?.(parsed, this.api);
    return parsed;
  }

  private async refreshFromDisk(uri: string): Promise<void> {
    const p = uriToPath(uri);
    const entry = await parseFile(p, this.layerFor(p), this.scanOptions(), false);
    if (entry) this.index.upsert(entry);
    else this.index.remove(uri);
  }

  /** Parse del documento abierto en su versión actual (con cache por versión). */
  private parsedFor(uri: string, sync: true): ParsedFile | undefined;
  private parsedFor(uri: string): Promise<ParsedFile | undefined>;
  private parsedFor(uri: string, sync?: true): ParsedFile | undefined | Promise<ParsedFile | undefined> {
    const doc = this.documents.get(uri);
    if (doc) {
      const cached = this.parsedByVersion.get(uri);
      if (cached && cached.version === doc.version) return sync ? cached.parsed : Promise.resolve(cached.parsed);
      const parsed = this.parseText(uri, doc.getText());
      this.parsedByVersion.set(uri, { version: doc.version, parsed });
      return sync ? parsed : Promise.resolve(parsed);
    }
    if (sync) return this.index.getFile(uri)?.parsed;
    return (async () => {
      const entry = this.index.getFile(uri);
      if (entry) return entry.parsed;
      const text = await this.getText(uri);
      return text === undefined ? undefined : this.parseText(uri, text);
    })();
  }

  /**
   * ¿El índice parsea este archivo solo por encabezados, o no lo parsea? Las tres razones del
   * escaneo: lo dice un plugin (generados), coincide con `index.headersOnly`, o pasa de
   * `index.maxFileSizeKB`.
   */
  /** Contexto del archivo entero para plegado y selección, o undefined si no se le dan rangos. */
  private async estructuraContext(rawUri: string): Promise<CursorContext | undefined> {
    const uri = normalizeUri(rawUri);
    const text = await this.getText(uri);
    if (text === undefined || this.sinModeloCompleto(uri, text)) return undefined;
    return this.cursorContext(rawUri, { line: 0, character: 0 });
  }

  private sinModeloCompleto(uri: string, text: string): boolean {
    if (!uri.startsWith('file:')) return false;
    const filePath = uriToPath(uri);
    const hint = this.parseHint(filePath);
    if (hint?.skip) return true;
    if (hint?.headersOnly !== undefined) return hint.headersOnly;
    if (text.length > this.settings.maxFileSizeKB * 1024) return true;
    this.headersGlob ??= headersOnlyMatcher(this.settings.headersOnly);
    return this.headersGlob(normalizePath(filePath));
  }

  /** Qué dice el primer plugin que opine sobre cómo parsear este archivo. */
  private parseHint(filePath: string): { headersOnly?: boolean; skip?: boolean } | undefined {
    for (const pl of this.plugins) {
      const h = pl.parseHint?.(filePath, this.api);
      if (h) return h;
    }
    return undefined;
  }

  /** Tokens codificados de un documento, o de `range` (lo visible). `undefined` si está apagado o no se puede leer. */
  private async encodedTokens(rawUri: string, range?: { start: { line: number; character: number }; end: { line: number; character: number } }): Promise<number[] | undefined> {
    if (!this.settings.semanticTokens) return undefined;
    const uri = normalizeUri(rawUri);
    const text = await this.getText(uri);
    if (text === undefined) return undefined;
    // Un archivo que el índice no parsea entero no se colorea por significado: el color sería a
    // medias, porque el índice no tiene sus símbolos, y son justo los que rompían el presupuesto
    // de `/range` (2 MB y miles de identificadores por pantalla). Queda el color de la gramática.
    if (this.sinModeloCompleto(uri, text)) return undefined;
    const ctx = await this.cursorContext(rawUri, { line: 0, character: 0 });
    if (!ctx) return undefined;
    return encodeTokens(semanticTokens(ctx, this.resolver, range));
  }

  async getText(uri: string): Promise<string | undefined> {
    const key = normalizeUri(uri);
    const doc = this.documents.get(key);
    if (doc) return doc.getText();
    try {
      return await readPrg(uriToPath(key));
    } catch {
      return undefined;
    }
  }

  async cursorContext(rawUri: string, position: { line: number; character: number }): Promise<CursorContext | undefined> {
    const uri = normalizeUri(rawUri);
    const text = await this.getText(uri);
    if (text === undefined) return undefined;
    let parsed = await this.parsedFor(uri);
    if (!parsed) parsed = this.parseText(uri, text);
    return buildCursorContext(uri, text, parsed, position, this.index, this.layerFor(uriToPath(uri)));
  }

  fileEntry(uri: string): FileEntry | undefined {
    return this.index.getFile(normalizeUri(uri));
  }

  /**
   * **Analizar workspace** (P3.5): calcula los diagnósticos de todas las fuentes del índice y los
   * publica sin abrir los archivos, para ver el estado de un sistema entero en el panel de problemas.
   *
   * Qué entra lo deciden dos cosas que ya existen y que el núcleo no tiene que saber nombrar: la capa
   * del archivo —solo las de `role: 'source'`— y el gancho `readOnly` del plugin, que es el que sabe
   * cuáles son los generados, los mocks y los stubs. Los que el índice no parsea enteros se saltean:
   * no se les puede calcular todo, y parsearlos acá multiplicaría el tiempo y la memoria.
   */
  async analyzeWorkspace(options: AnalyzeOptions = {}): Promise<AnalyzeResult> {
    const t0 = Date.now();
    const candidatos = [...this.index.allFiles()].filter(
      (f) => f.uri.startsWith('file:') && f.layer.role === 'source' && !readOnlyReason(f.uri, this.api),
    );
    // El cliente ya creó la barra y la muestra cancelable: acá solo se le informa el avance. Sin token
    // (headless, tests) `attachWorkDoneProgress` devuelve un informador que no hace nada.
    const progress = this.connection.window.attachWorkDoneProgress(options.workDoneToken);
    progress.begin('Analizando el workspace…', 0, `0/${candidatos.length} archivos`, true);
    let archivos = 0;
    let avisos = 0;
    let saltados = 0;
    let cortado = false;
    try {
      for (let i = 0; i < candidatos.length; i++) {
        const f = candidatos[i];
        if (i % 25 === 0) {
          if (options.token?.isCancellationRequested) {
            cortado = true;
            break;
          }
          progress.report(Math.round((i / Math.max(candidatos.length, 1)) * 100), `${i}/${candidatos.length} archivos`);
          // Cede el hilo: un análisis de miles de archivos no puede dejar al servidor sin responder.
          await new Promise((r) => setImmediate(r));
        }
        let diagnostics: Diagnostic[];
        try {
          const text = await this.getText(f.uri);
          if (text === undefined || this.sinModeloCompleto(f.uri, text)) {
            saltados++;
            continue;
          }
          diagnostics = this.computeDiagnostics(f.uri, text, f.parsed);
        } catch (e) {
          this.connection.console.error(`Analizar ${path.basename(uriToPath(f.uri))}: ${(e as Error).message}`);
          saltados++;
          continue;
        }
        archivos++;
        avisos += diagnostics.length;
        // Los abiertos los maneja el recálculo en vivo; acá solo se guarda para cuando se cierren.
        this.analyzed.set(f.uri, diagnostics);
        if (!this.documents.has(f.uri)) this.connection.sendDiagnostics({ uri: f.uri, diagnostics });
      }
    } finally {
      progress.done();
    }
    const ms = Date.now() - t0;
    this.tracer.log(
      `analyze ${formatMs(ms)} ms — ${archivos} archivos, ${avisos} avisos, ${saltados} salteados${cortado ? ', cortado' : ''}`,
    );
    return { files: archivos, diagnostics: avisos, skipped: saltados, ms, cancelled: cortado };
  }

  /** **Limpiar diagnósticos del workspace**: borra lo que publicó el análisis. */
  clearAnalysis(): number {
    const n = this.analyzed.size;
    for (const uri of this.analyzed.keys()) {
      // Un archivo abierto conserva los suyos: los recalcula el servidor en cada edición.
      if (!this.documents.has(uri)) this.connection.sendDiagnostics({ uri, diagnostics: [] });
    }
    this.analyzed.clear();
    return n;
  }

  private publishDiagnostics(uri: string): void {
    const doc = this.documents.get(uri);
    if (!doc) return;
    const parsed = this.parsedFor(uri, true);
    if (!parsed) return;
    const diagnostics = this.computeDiagnostics(uri, doc.getText(), parsed);
    this.connection.sendDiagnostics({ uri: doc.uri, version: doc.version, diagnostics });
  }

  /**
   * Todos los diagnósticos de un archivo. Lo usan el recálculo al editar y el análisis del workspace
   * (P3.5): los dos tienen que dar lo mismo, así que hay un solo lugar donde se calculan.
   */
  private computeDiagnostics(uri: string, text: string, parsed: ParsedFile): Diagnostic[] {
    const timing = this.tracer.timing;
    // Con la traza apagada no se toma ningún tiempo.
    const t0 = timing ? this.tracer.now() : 0;
    const tramos: string[] = [];
    let mark = t0;
    const lap = (name: string): void => {
      if (!timing) return;
      const now = this.tracer.now();
      tramos.push(`${name} ${formatMs(now - mark)} ms`);
      mark = now;
    };
    lap('parse');
    const entry: FileEntry = { uri, parsed, layer: this.layerFor(uriToPath(uri)) };
    let base = reclassifyNoteDiagnostics(parsed.diagnostics, parsed);
    for (const pl of this.plugins) if (pl.transformDiagnostics) base = pl.transformDiagnostics(base, entry, this.api);
    const diagnostics: Diagnostic[] = [];
    const lines = splitLines(text);
    // Las directivas del archivo (P3.3), una sola vez: después se consultan por diagnóstico.
    const callados = suppressionsOf(lines, this.suppressPrefixes, this.rules);
    /** Publica el diagnóstico, salvo que su regla esté apagada o suprimida en esa línea. */
    const push = (d: ParseDiagnostic): void => {
      if (callados.map.has(d.range.start.line, d.code)) return;
      const lsp = toLspDiagnostic(d, this.source, this.ruleContext);
      if (lsp) diagnostics.push(lsp);
    };
    for (const d of base) push(d);
    for (const d of callados.diagnostics) push(d);
    lap('core');
    try {
      for (const d of noteDiagnostics(entry, lines, this.noteSettings(), this.index)) push(d);
    } catch (e) {
      this.connection.console.error(`NOTE: ${(e as Error).message}`);
    }
    lap('note');
    const argChecks = {
      types: !this.rules.isOff('T1'),
      dodefaultArguments: !this.rules.isOff('A1'),
      assignments: !this.rules.isOff('T2'),
    };
    if (argChecks.types || argChecks.dodefaultArguments || argChecks.assignments) {
      try {
        for (const d of argumentDiagnostics(uri, text, parsed, this.index, this.resolver, entry.layer, argChecks)) push(d);
      } catch (e) {
        this.connection.console.error(`Argumentos: ${(e as Error).message}`);
      }
      lap('argumentos');
    }
    if (!this.rules.isOff('L2')) {
      try {
        for (const d of unusedLocalDiagnostics(uri, text, parsed, this.api)) push(d);
      } catch (e) {
        this.connection.console.error(`Locales sin usar: ${(e as Error).message}`);
      }
      lap('locales');
    }
    if (!this.rules.isOff(LONG_METHOD)) {
      try {
        const max = this.rules.numberOption(LONG_METHOD, 'max', DEFAULT_MAX_METHOD_LINES);
        for (const d of longMethodDiagnostics(uri, text, parsed, this.api, max)) push(d);
      } catch (e) {
        this.connection.console.error(`Métodos largos: ${(e as Error).message}`);
      }
      lap('métodos largos');
    }
    if (!this.rules.isOff(DEEP_NESTING)) {
      try {
        const max = this.rules.numberOption(DEEP_NESTING, 'max', DEFAULT_MAX_NESTING);
        for (const d of deepNestingDiagnostics(uri, text, parsed, this.api, max)) push(d);
      } catch (e) {
        this.connection.console.error(`Anidamiento: ${(e as Error).message}`);
      }
      lap('anidamiento');
    }
    if (!this.rules.isOff('N7')) {
      try {
        const ctx = buildCursorContext(uri, text, parsed, { line: 0, character: 0 }, this.index, entry.layer);
        for (const d of deprecatedUseDiagnostics(ctx, this.resolver)) push(d);
      } catch (e) {
        this.connection.console.error(`Obsoletos: ${(e as Error).message}`);
      }
      lap('obsoletos');
    }
    if (!this.rules.isOff('L1')) {
      try {
        for (const d of undeclaredVariableDiagnostics(uri, text, parsed, this.api)) push(d);
      } catch (e) {
        this.connection.console.error(`Variables: ${(e as Error).message}`);
      }
      lap('variables');
    }
    for (const pl of this.plugins) {
      try {
        for (const d of pl.diagnose?.(entry, { text, lines }, this.api) ?? []) push(d);
      } catch (e) {
        this.connection.console.error(`${pl.id}: ${(e as Error).message}`);
      }
      lap(pl.id);
    }
    if (timing) {
      this.tracer.log(
        `diagnostics ${formatMs(this.tracer.since(t0))} ms ${path.basename(uriToPath(uri))} — ${tramos.join(', ')} · ${diagnostics.length} avisos`,
      );
    }
    return diagnostics;
  }
}

export function startHost(connection: Connection, options: HostOptions = {}): LspHost {
  const host = new LspHost(connection, options);
  host.start();
  return host;
}
