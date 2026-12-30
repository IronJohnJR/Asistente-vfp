/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

import { MarkupKind, SignatureInformation } from 'vscode-languageserver-types';
import { nativeFunction } from 'asistente-core';

/** Firma de una función nativa (solo si la llamada no tiene receptor). */
export function nativeSignature(callee: string, hasReceiver: boolean): SignatureInformation[] | undefined {
  if (hasReceiver) return undefined;
  const fn = nativeFunction(callee);
  if (!fn) return undefined;
  let label = `${fn.name}(`;
  const parameters = fn.params.map((p, i) => {
    label += i === 0 ? ' ' : ', ';
    const text = p.optional ? `[${p.name}]` : p.name;
    const start = label.length;
    label += text;
    return { label: [start, label.length] as [number, number], documentation: { kind: MarkupKind.Markdown, value: p.text } };
  });
  label += fn.params.length ? ' )' : ')';
  if (fn.returns) label += ` → ${fn.returns}`;
  return [{ label, parameters, documentation: { kind: MarkupKind.Markdown, value: `${fn.description}\n\n_Función nativa de VFP._` } }];
}
