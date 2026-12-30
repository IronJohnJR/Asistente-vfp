/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

import type { CodeAction, CompletionItem, CompletionList, Connection, Diagnostic, ServerCapabilities, SignatureInformation } from 'vscode-languageserver';
import type { AnalysisApi, AnalysisPlugin, ClassEntry, CursorContext, Rng, StringCallContext } from 'asistente-core';
import type { CompletionWord } from './completion';

/** Lo que el servidor de lenguaje le ofrece a un plugin: el análisis del núcleo, más la conexión con el editor. */
export interface HostApi extends AnalysisApi {
  connection: Connection;
  plugins(): VfpPlugin[];
  /**
   * Envuelve un handler LSP del plugin para que la traza registre cuánto tardó. Es el mismo
   * envoltorio que usa el núcleo; con `trace: "off"` no toma el tiempo.
   */
  traced<A extends unknown[], R>(label: string, handler: (...args: A) => R): (...args: A) => R;
}

/**
 * Plugin de la extensión: los ganchos de análisis del núcleo, más los del editor. Lo que solo analiza
 * conviene escribirlo como `AnalysisPlugin`, para que funcione también sin editor.
 */
export interface VfpPlugin extends AnalysisPlugin<HostApi> {
  capabilities?(): Partial<ServerCapabilities>;
  /** Registra handlers LSP adicionales. */
  register?(api: HostApi): void;
  /** Firmas para llamadas que no resolvió el índice (por ejemplo, funciones nativas de VFP). */
  signatureFallback?(callee: string, hasReceiver: boolean): SignatureInformation[] | undefined;
  /** Code actions adicionales. */
  codeActions?(uri: string, diagnostics: Diagnostic[], range: Rng, api: HostApi): Promise<CodeAction[]> | CodeAction[];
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
}

/** Cómo se escriben las plantillas de código: lo propio de cada framework. */
export interface TemplateStyle {
  /** Línea separadora antes de cada método, sin el salto final. Vacío: no se pone. */
  separator?: string;
  /** Indentación de los miembros dentro de una clase. */
  indent?: string;
}
