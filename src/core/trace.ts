/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

import * as path from 'path';
import { uriToPath } from './uri';

/** Modo de la traza de tiempos (setting `<sección>.trace`). */
export type TraceMode = 'off' | 'timing';

export function readTraceMode(value: unknown): TraceMode {
  return value === 'timing' ? 'timing' : 'off';
}

/** `42` / `3.7`: entero desde 10 ms, un decimal abajo. */
export function formatMs(ms: number): string {
  return ms >= 10 ? String(Math.round(ms)) : ms.toFixed(1);
}

/** Nombre corto del archivo al que se refiere una request, para la línea de traza. */
function docLabel(params: unknown): string {
  if (!params || typeof params !== 'object') return '';
  const p = params as { textDocument?: { uri?: string }; item?: { uri?: string }; uri?: string };
  const uri = p.textDocument?.uri ?? p.item?.uri ?? p.uri;
  if (typeof uri !== 'string' || !uri) return '';
  try {
    return path.basename(uriToPath(uri));
  } catch {
    return uri;
  }
}

function isPromise(v: unknown): v is Promise<unknown> {
  return !!v && typeof (v as Promise<unknown>).then === 'function';
}

/**
 * Cronómetro de los handlers y de los tramos largos. Con `off` no toma el tiempo: el envoltorio
 * llama al handler original sin medir ni asignar nada.
 */
export class Tracer {
  private mode: TraceMode = 'off';

  constructor(private readonly sink: (message: string) => void) {}

  setMode(mode: TraceMode): void {
    this.mode = mode;
  }

  get timing(): boolean {
    return this.mode === 'timing';
  }

  /** Marca de tiempo para medir un tramo. Solo tiene sentido llamarla con `timing`. */
  now(): number {
    return performance.now();
  }

  /** Milisegundos desde `from`. */
  since(from: number): number {
    return performance.now() - from;
  }

  log(line: string): void {
    if (this.mode === 'timing') this.sink(`[timing] ${line}`);
  }

  /** `[timing] completion 42 ms mensajes.prg` */
  logRequest(label: string, ms: number, detail: string): void {
    this.log(`${label} ${formatMs(ms)} ms${detail ? ` ${detail}` : ''}`);
  }

  /**
   * Envuelve un handler LSP para registrar cuánto tardó. El nombre del archivo sale del primer
   * argumento (`textDocument.uri`, `item.uri` o `uri`). Soporta handlers síncronos y asíncronos.
   */
  handler<A extends unknown[], R>(label: string, fn: (...args: A) => R): (...args: A) => R {
    return (...args: A): R => {
      if (!this.timing) return fn(...args);
      const started = performance.now();
      const detail = docLabel(args[0]);
      const done = (): void => this.logRequest(label, performance.now() - started, detail);
      let result: R;
      try {
        result = fn(...args);
      } catch (e) {
        done();
        throw e;
      }
      if (isPromise(result)) {
        return result.then(
          (v) => {
            done();
            return v;
          },
          (e) => {
            done();
            throw e;
          },
        ) as R;
      }
      done();
      return result;
    };
  }
}
