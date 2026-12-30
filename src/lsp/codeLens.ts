/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

import { CodeLens, Location } from 'vscode-languageserver-types';
import type { ParsedFile } from 'asistente-core';
import type { HostApi } from './plugin';

/** Comando que el cliente usa para abrir la lista de ubicaciones en un *peek*. */
export const SHOW_LOCATIONS_COMMAND = 'asistenteVfp.showLocations';

/**
 * CodeLens de herencia: "N subclases" sobre una clase y "N overrides · redefine Padre.Metodo"
 * sobre un método. Un plugin puede sumar texto propio con el gancho `codeLens` (por ejemplo cómo
 * crea la clase una fábrica del framework).
 */
export function codeLenses(parsed: ParsedFile, api: HostApi, command = SHOW_LOCATIONS_COMMAND): CodeLens[] {
  const lenses: CodeLens[] = [];
  const index = api.index;
  const plugins = api.plugins();
  for (const cls of parsed.classes) {
    const subs = index.descendants(cls.name);
    const parts: string[] = [];
    if (subs.length) parts.push(`${subs.length} ${subs.length === 1 ? 'subclase' : 'subclases'}`);
    const entry = index.getClass(cls.name, { fromUri: parsed.uri });
    if (entry) {
      for (const p of plugins) parts.push(...(p.codeLens?.(entry, api) ?? []));
    }
    if (parts.length) {
      lenses.push({
        range: cls.nameRange,
        command: {
          title: parts.join(' · '),
          command: subs.length ? command : '',
          arguments: subs.length
            ? [cls.uri, cls.nameRange.start, subs.map((s) => Location.create(s.decl.uri, s.decl.nameRange))]
            : undefined,
        },
      });
    }
    for (const m of cls.members) {
      if (m.kind !== 'method') continue;
      const overrides = index.overrides(cls.name, m.name);
      const base = entry ? index.findInAncestors(entry, m.name) : undefined;
      const titles: string[] = [];
      if (overrides.length) titles.push(`${overrides.length} ${overrides.length === 1 ? 'override' : 'overrides'}`);
      if (base?.owner) titles.push(`redefine ${base.owner.decl.name}.${m.name}`);
      if (!titles.length) continue;
      const locs = [
        ...overrides.map((o) => Location.create(o.decl.uri, o.decl.nameRange)),
        ...(base ? [Location.create(base.decl.uri, base.decl.nameRange)] : []),
      ];
      lenses.push({
        range: m.nameRange,
        command: { title: titles.join(' · '), command, arguments: [m.uri, m.nameRange.start, locs] },
      });
    }
  }
  return lenses;
}
