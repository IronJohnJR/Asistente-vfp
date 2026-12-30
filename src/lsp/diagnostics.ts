/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

import { DiagnosticSeverity, type Diagnostic, type DiagnosticTag } from 'vscode-languageserver-types';
import { publishedSeverity, type ParseDiagnostic, type PublishedSeverity, type RuleRegistry } from 'asistente-core';

export const DIAGNOSTIC_SOURCE = 'Asistente VFP';

const SEVERITY: Record<PublishedSeverity, DiagnosticSeverity> = {
  error: DiagnosticSeverity.Error,
  warning: DiagnosticSeverity.Warning,
  information: DiagnosticSeverity.Information,
  hint: DiagnosticSeverity.Hint,
};

/** De dónde salen la severidad y el link a la documentación de cada regla. */
export interface RuleContext {
  rules: RuleRegistry;
  /** URL del README de esta distribución. Sin ella, el diagnóstico no lleva link. */
  docBaseUrl?: string;
}

/**
 * Pasa un diagnóstico al formato del editor. Devuelve `undefined` cuando la regla está en `off`: eso
 * es lo que significa apagarla, que no se publique.
 */
export function toLspDiagnostic(d: ParseDiagnostic, source = DIAGNOSTIC_SOURCE, ctx?: RuleContext): Diagnostic | undefined {
  const severity = publishedSeverity(d, ctx?.rules);
  if (!severity) return undefined;
  const anchor = ctx?.rules.get(d.code)?.docAnchor;
  return {
    range: d.range,
    severity: SEVERITY[severity],
    code: d.code,
    codeDescription: ctx?.docBaseUrl && anchor ? { href: `${ctx.docBaseUrl}#${anchor}` } : undefined,
    source,
    message: d.message,
    data: d.data,
    tags: d.tags as DiagnosticTag[] | undefined,
    relatedInformation: d.related?.map((r) => ({ location: { uri: r.uri, range: r.range }, message: r.message })),
  };
}
