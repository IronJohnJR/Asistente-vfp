/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

/**
 * Rename nivel 1 (P1.7): variables locales y parámetros, dentro de su método.
 *
 * Es el caso de alcance cerrado, el único que se puede cambiar **completo**: la declaración, los
 * usos, la firma y los `m.nombre` del método, y nada más. Métodos y propiedades son otro nivel.
 *
 * Lo que no se puede garantizar se rechaza con un mensaje en lugar de hacerlo a medias.
 */

import { AnnotatedTextEdit, ChangeAnnotation, TextEdit, WorkspaceEdit } from 'vscode-languageserver-types';
import type { Rng, VarDecl } from '../model';
import type { HostApi } from '../plugin';
import { variableOccurrences, variableScope } from './context';
import type { CursorContext } from './resolve';

/** Error con el motivo por el que no se puede renombrar. El host lo manda como respuesta de error. */
export class RenameError extends Error {}

export const SOLO_VARIABLES = 'Por ahora solo se renombran variables locales y parámetros.';
export const CON_MACROS = 'El método usa macros (&): el nombre puede armarse en tiempo de ejecución, así que el cambio no sería seguro.';
export const ANOTACION_STRING = 'enString';

const IDENTIFICADOR_RE = /^[A-Za-z_]\w*$/;

/** Alcances que no terminan en el método: renombrar solo acá dejaría usos sin cambiar. */
const FUERA_DEL_METODO: VarDecl['kind'][] = ['public', 'private', 'this'];

interface Objetivo {
  word: string;
  range: Rng;
  decl: VarDecl;
  scope: { startLine: number; endLine: number };
}

/** La variable bajo el cursor, si se puede renombrar; si no, un `RenameError` con el motivo. */
function objetivo(ctx: CursorContext, api: HostApi): Objetivo {
  const target = api.resolver.resolveAt(ctx);
  if (!target || target.kind !== 'variable' || !target.variable) throw new RenameError(SOLO_VARIABLES);
  if (FUERA_DEL_METODO.includes(target.variable.kind)) throw new RenameError(SOLO_VARIABLES);
  const scope = variableScope(ctx, true);
  if (usaMacros(ctx, scope)) throw new RenameError(CON_MACROS);
  return { word: target.word, range: target.range, decl: target.variable, scope };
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
  return { range: o.range, placeholder: o.word };
}

export interface RenameOptions {
  /** El cliente soporta `changeAnnotations` (vista previa con cambios a confirmar). */
  annotations?: boolean;
}

/**
 * Cambios del rename. Los usos dentro de un literal de texto (`evaluate("lcX")`) van como cambio
 * **a confirmar**: pueden ser el nombre de la variable o cualquier otra cosa que se escriba igual.
 * Si el cliente no sabe mostrarlos sin aplicar, se dejan afuera: no se cambia un string a ciegas.
 */
export function renameEdits(ctx: CursorContext, newName: string, api: HostApi, options: RenameOptions = {}): WorkspaceEdit {
  const o = objetivo(ctx, api);
  const nombre = newName.trim();
  if (!IDENTIFICADOR_RE.test(nombre)) throw new RenameError(`"${newName}" no es un nombre válido para una variable de VFP.`);
  const lower = nombre.toLowerCase();
  if (lower !== o.word.toLowerCase()) {
    const choque = (ctx.member?.locals ?? []).find((v) => v.name.toLowerCase() === lower);
    if (choque) throw new RenameError(`Ya hay ${choque.kind === 'parameter' ? 'un parámetro' : 'una variable'} "${choque.name}" en este método.`);
  }
  const edits: (TextEdit | AnnotatedTextEdit)[] = [];
  let hayString = false;
  for (const uso of variableOccurrences(ctx, o.word, o.scope)) {
    if (!uso.inString) {
      edits.push(TextEdit.replace(uso.range, nombre));
      continue;
    }
    if (!options.annotations) continue;
    hayString = true;
    edits.push(AnnotatedTextEdit.replace(uso.range, nombre, ANOTACION_STRING));
  }
  const edit: WorkspaceEdit = { documentChanges: [{ textDocument: { uri: ctx.uri, version: null }, edits }] };
  if (hayString) {
    edit.changeAnnotations = {
      [ANOTACION_STRING]: ChangeAnnotation.create(
        'Dentro de un string',
        true,
        'Puede ser el nombre de la variable (por ejemplo en evaluate) o un texto que se escribe igual.',
      ),
    };
  }
  return edit;
}
