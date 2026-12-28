import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { SymbolIndex, LayerInfo } from '../src/core/index/symbolIndex';
import { scanRoots } from '../src/core/index/workspaceScanner';
import { buildCursorContext, Resolver } from '../src/core/features/resolve';
import { semanticTokens } from '../src/core/features/semanticTokens';
import { deprecatedUseDiagnostics } from '../src/core/features/deprecatedUses';
import { unusedLocalDiagnostics } from '../src/core/features/unusedLocals';
import { longMethodDiagnostics } from '../src/core/features/methodLength';
import { deepNestingDiagnostics } from '../src/core/features/nesting';
import { foldingRanges } from '../src/core/features/folding';
import { completion, templateCompletion } from '../src/core/features/completion';
import { argumentDiagnostics, ASSIGN_TYPE_MISMATCH, DODEFAULT_ARITY } from '../src/core/features/argumentTypes';
import { readOnlyReason } from '../src/core/features/rename';
import { undeclaredVariableDiagnostics } from '../src/core/features/undeclaredVariables';
import { parsePrg } from '../src/core/parser/prgParser';
import { readPrgSync } from '../src/core/text/encoding';
import { pathToUri } from '../src/core/uri';
import type { HostApi } from '../src/core/plugin';

/**
 * Medición sobre un repo real. Solo corre con VFP_BENCH_ROOT definido, por ejemplo:
 *   VFP_BENCH_ROOT=c:/ruta/a/un/sistema/vfp npx vitest run test/bench.test.ts
 */
const root = process.env.VFP_BENCH_ROOT;
const LAYER: LayerInfo = { id: 'ws', label: 'ws', priority: 0, role: 'source' };
const SCAN = {
  exclude: ['**/node_modules/**', '**/.git/**', '**/bin/**', '**/obj/**'],
  headersOnly: ['**/*Generated*/**'],
  maxFileSizeKB: 512,
  callNames: [],
  fallbackComments: true,
};

describe.skipIf(!root)('bench', () => {
  it('indexa el repo', async () => {
    const index = new SymbolIndex();
    const started = Date.now();
    const total = await scanRoots([{ path: root!, layer: LAYER }], index, SCAN);
    const secs = (Date.now() - started) / 1000;
    console.log(`${total} archivos, ${index.classNames().length} clases, ${secs.toFixed(1)} s`);
    expect(total).toBeGreaterThan(0);
  }, 600_000);

  /**
   * E2.3: el presupuesto de `/range` es lo que importa, porque es lo que pide el editor al
   * desplazarse. Se miden solo los archivos que el servidor colorea: los que pasan de
   * `maxFileSizeKB`, o que un plugin marca como generados, el índice no los parsea enteros y el
   * host no les emite tokens.
   */
  it('semantic tokens en los archivos más grandes que se colorean', async () => {
    const index = new SymbolIndex();
    await scanRoots([{ path: root!, layer: LAYER }], index, SCAN);
    const resolver = new Resolver(index, () => [], () => ({}) as HostApi);

    const archivos = [...index.allFiles()]
      .map((f) => {
        const p = f.uri.replace(/^file:\/\/\//, '').replace(/%20/g, ' ');
        let size = 0;
        try {
          size = fs.statSync(decodeURIComponent(p)).size;
        } catch {
          /* fuera del disco: se saltea */
        }
        return { uri: f.uri, path: decodeURIComponent(p), size };
      })
      .filter((f) => f.size > 0 && f.size <= SCAN.maxFileSizeKB * 1024)
      .sort((a, b) => b.size - a.size)
      .slice(0, 5);

    let peorFull = 0;
    let peorRange = 0;
    for (const f of archivos) {
      const text = readPrgSync(f.path);
      const parsed = parsePrg(text, f.uri);
      const ctx = buildCursorContext(f.uri, text, parsed, { line: 0, character: 0 }, index, LAYER);

      const t0 = Date.now();
      const full = semanticTokens(ctx, resolver);
      const msFull = Date.now() - t0;

      // Una pantalla: 60 líneas en el medio del archivo.
      const start = Math.max(0, Math.floor(ctx.lines.length / 2) - 30);
      const t1 = Date.now();
      const parcial = semanticTokens(ctx, resolver, { start: { line: start, character: 0 }, end: { line: start + 60, character: 0 } });
      const msRange = Date.now() - t1;

      peorFull = Math.max(peorFull, msFull);
      peorRange = Math.max(peorRange, msRange);
      console.log(
        `${path.basename(f.path)}  ${(f.size / 1024).toFixed(0)} KB  ${ctx.lines.length} líneas  ` +
          `full ${msFull} ms (${full.length} tokens)  /range ${msRange} ms (${parcial.length})`,
      );
    }
    console.log(`peor caso: full ${peorFull} ms, /range ${peorRange} ms (presupuesto de /range: 50 ms)`);
    expect(peorRange).toBeLessThanOrEqual(50);
    expect(archivos.length).toBeGreaterThan(0);
  }, 600_000);
/**
   * E2.4: el plegado se pide al abrir el archivo y después de cada edición, así que entra en el
   * presupuesto de «al escribir» (100 ms). Se miden los mismos archivos que el servidor pliega: los
   * que el índice no parsea enteros quedan con el plegado por indentación de VS Code.
   */
  it('folding en los archivos más grandes que se pliegan', async () => {
    const index = new SymbolIndex();
    await scanRoots([{ path: root!, layer: LAYER }], index, SCAN);

    const archivos = [...index.allFiles()]
      .map((f) => {
        const p = decodeURIComponent(f.uri.replace(/^file:\/\/\//, '').replace(/%20/g, ' '));
        let size = 0;
        try {
          size = fs.statSync(p).size;
        } catch {
          /* fuera del disco: se saltea */
        }
        return { uri: f.uri, path: p, size };
      })
      .filter((f) => f.size > 0 && f.size <= SCAN.maxFileSizeKB * 1024)
      .sort((a, b) => b.size - a.size)
      .slice(0, 5);

    let peor = 0;
    for (const f of archivos) {
      const text = readPrgSync(f.path);
      const parsed = parsePrg(text, f.uri);
      // Se mide lo que cuesta la request entera: armar el contexto (escaneo del archivo) y plegar.
      const t0 = Date.now();
      const ctx = buildCursorContext(f.uri, text, parsed, { line: 0, character: 0 }, index, LAYER);
      const msCtx = Date.now() - t0;
      const rangos = foldingRanges(ctx);
      const ms = Date.now() - t0;
      peor = Math.max(peor, ms);
      console.log(`${path.basename(f.path)}  ${(f.size / 1024).toFixed(0)} KB  ${ctx.lines.length} líneas  folding ${ms} ms (contexto ${msCtx} ms, ${rangos.length} rangos)`);
    }
    console.log(`peor caso: ${peor} ms (presupuesto al escribir: 100 ms)`);
    expect(peor).toBeLessThanOrEqual(100);
    expect(archivos.length).toBeGreaterThan(0);
  }, 600_000);

  /**
   * P2.1: los overrides se arman en cada tecla mientras se escribe `function` dentro de una clase, así
   * que entran en el presupuesto de «al escribir» (100 ms). Se miden las clases con más métodos
   * heredados del repo, que son el peor caso: la cadena de ancestros ya está en memoria, pero el texto
   * de cada snippet se arma acá.
   */
  it('overrides al escribir function en las clases con más métodos heredados', async () => {
    const index = new SymbolIndex();
    await scanRoots([{ path: root!, layer: LAYER }], index, SCAN);
    const api = { index, resolver: new Resolver(index, () => [], () => api), plugins: () => [] } as unknown as HostApi;

    const clases = index
      .classNames()
      .map((n) => index.getClass(n)!)
      .filter((c) => c?.decl.parent)
      .map((c) => ({ c, heredados: index.ancestors(c).reduce((n, a) => n + a.decl.members.length, 0) }))
      .sort((a, b) => b.heredados - a.heredados)
      .slice(0, 5);

    let peor = 0;
    for (const { c, heredados } of clases) {
      const text = readPrgSync(decodeURIComponent((c.fileUri ?? c.decl.uri).replace(/^file:\/\/\//, '')));
      // Se escribe `fun` en la línea siguiente al `define class`, que es donde el editor pide la lista.
      const lineas = text.split(/\r\n|\n|\r/);
      lineas.splice(c.decl.range.start.line + 1, 0, '\tfun');
      const conTexto = lineas.join('\r\n');
      const parsed = parsePrg(conTexto, c.decl.uri);
      const pos = { line: c.decl.range.start.line + 1, character: 4 };
      // Se mide la request entera: armar el contexto y la lista.
      const t0 = Date.now();
      const ctx = buildCursorContext(c.decl.uri, conTexto, parsed, pos, index, LAYER);
      const items = templateCompletion(ctx, { noteCategories: [] }, api) ?? [];
      const ms = Date.now() - t0;
      peor = Math.max(peor, ms);
      console.log(`${c.decl.name}  ${heredados} miembros heredados  ${ms} ms  (${items.length} ítems)`);
    }
    console.log(`peor caso: ${peor} ms (presupuesto al escribir: 100 ms)`);
    expect(peor).toBeLessThanOrEqual(100);
    expect(clases.length).toBeGreaterThan(0);
  }, 600_000);

  /**
   * P2.2: la completion de argumentos de `dodefault(` se evalúa en cada pedido de completion, así que
   * lo que hay que medir es la request entera (`completion`), no solo el ítem. Se buscan los archivos
   * más grandes que de verdad llaman a `dodefault(` y se pide la lista con el cursor adentro.
   */
  it('completion dentro de un dodefault( en los archivos más grandes que lo usan', async () => {
    const index = new SymbolIndex();
    await scanRoots([{ path: root!, layer: LAYER }], index, SCAN);
    const api = { index, resolver: new Resolver(index, () => [], () => api), plugins: () => [] } as unknown as HostApi;

    const candidatos = [...index.allFiles()]
      .map((f) => {
        const p = decodeURIComponent(f.uri.replace(/^file:\/\/\//, '').replace(/%20/g, ' '));
        let size = 0;
        try {
          size = fs.statSync(p).size;
        } catch {
          /* fuera del disco: se saltea */
        }
        return { uri: f.uri, path: p, size };
      })
      .filter((f) => f.size > 0 && f.size <= SCAN.maxFileSizeKB * 1024)
      .sort((a, b) => b.size - a.size);

    let peor = 0;
    let medidos = 0;
    for (const f of candidatos) {
      if (medidos >= 5) break;
      const text = readPrgSync(f.path);
      // Parsear es lo caro: se saltean antes los archivos que no llaman a dodefault.
      if (!/\bdodefault\s*\(/i.test(text)) continue;
      const lineas = text.split(/\r\n|\n|\r/);
      const parsed = parsePrg(text, f.uri);
      for (let linea = 0; linea < lineas.length && medidos < 5; linea++) {
        const col = lineas[linea].toLowerCase().indexOf('dodefault(');
        if (col < 0 || /^\s*[*&]/.test(lineas[linea])) continue;
        // Se mide la request entera: armar el contexto y la lista.
        const t0 = Date.now();
        const ctx = buildCursorContext(f.uri, text, parsed, { line: linea, character: col + 'dodefault('.length }, index, LAYER);
        const lista = completion(ctx, { noteCategories: [] }, api);
        const ms = Date.now() - t0;
        // Solo cuenta el archivo si el ítem salió: con un método sin parámetros se corta antes y no se mide nada.
        if (lista.items[0]?.sortText !== '0_dodefault') continue;
        medidos++;
        peor = Math.max(peor, ms);
        console.log(`${path.basename(f.path)}  ${(f.size / 1024).toFixed(0)} KB  completion en dodefault( ${ms} ms  (${lista.items.length} ítems, primero: ${lista.items[0].label})`);
      }
    }
    console.log(`peor caso: ${peor} ms (presupuesto al escribir: 100 ms)`);
    expect(peor).toBeLessThanOrEqual(100);
    expect(medidos).toBeGreaterThan(0);
  }, 600_000);

  /**
   * P2.3: A1 va en el mismo recorrido que H5, pero obliga a resolver todos los `dodefault(` aunque ningún
   * argumento tenga tipo inequívoco, que antes se salteaba. Entra en el presupuesto de diagnósticos al
   * editar (300 ms con el debounce actual). Se miden los archivos más grandes que el servidor analiza.
   */
  it('diagnósticos de argumentos (H5 + A1) en los archivos más grandes', async () => {
    const index = new SymbolIndex();
    await scanRoots([{ path: root!, layer: LAYER }], index, SCAN);
    const resolver = new Resolver(index, () => [], () => ({}) as HostApi);

    const archivos = [...index.allFiles()]
      .map((f) => {
        const p = decodeURIComponent(f.uri.replace(/^file:\/\/\//, '').replace(/%20/g, ' '));
        let size = 0;
        try {
          size = fs.statSync(p).size;
        } catch {
          /* fuera del disco: se saltea */
        }
        return { uri: f.uri, path: p, size };
      })
      .filter((f) => f.size > 0 && f.size <= SCAN.maxFileSizeKB * 1024)
      .sort((a, b) => b.size - a.size)
      .slice(0, 5);

    let peor = 0;
    for (const f of archivos) {
      const text = readPrgSync(f.path);
      const parsed = parsePrg(text, f.uri);
      const t0 = Date.now();
      const d = argumentDiagnostics(f.uri, text, parsed, index, resolver, LAYER, { types: true, dodefaultArguments: true, assignments: true });
      const ms = Date.now() - t0;
      peor = Math.max(peor, ms);
      const a1 = d.filter((x) => x.code === DODEFAULT_ARITY).length;
      const t2 = d.filter((x) => x.code === ASSIGN_TYPE_MISMATCH).length;
      console.log(`${path.basename(f.path)}  ${(f.size / 1024).toFixed(0)} KB  argumentos ${ms} ms  (${d.length} avisos, ${a1} de A1, ${t2} de T2)`);
    }
    console.log(`peor caso: ${peor} ms (presupuesto de diagnósticos al editar: 300 ms)`);
    expect(peor).toBeLessThanOrEqual(300);
    expect(archivos.length).toBeGreaterThan(0);

    const api = { plugins: () => [], index } as unknown as HostApi;
    // P3.6: cuántos avisos de cada regla salen en todo el repo, que es lo que dice si se puede dejar
    // encendida por defecto. Se mide sobre los mismos archivos que ve el análisis del workspace.
    const todos = [...index.allFiles()]
      .map((e) => ({ uri: e.uri, path: decodeURIComponent(e.uri.replace(/^file:\/\/\//, '').replace(/%20/g, ' ')) }))
      .filter((e) => !readOnlyReason(e.uri, api));
    const cuenta = new Map<string, number>();
    const conAviso = new Map<string, number>();
    const t0 = Date.now();
    for (const e of todos) {
      let d;
      try {
        const text = readPrgSync(e.path);
        d = argumentDiagnostics(e.uri, text, parsePrg(text, e.uri), index, resolver, LAYER, { types: true, dodefaultArguments: true, assignments: true });
      } catch {
        continue;
      }
      for (const code of new Set(d.map((x) => x.code))) conAviso.set(code, (conAviso.get(code) ?? 0) + 1);
      for (const x of d) cuenta.set(x.code, (cuenta.get(x.code) ?? 0) + 1);
    }
    for (const [code, n] of [...cuenta].sort()) {
      console.log(`${code} en todo el repo: ${n} avisos en ${conAviso.get(code)} de ${todos.length} archivos`);
    }
    console.log(`recorrido completo: ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  }, 600_000);

  /**
   * P2.4: L1 no resuelve llamadas, así que el costo es el del recorrido. Además del tiempo se
   * cuentan los avisos de todo el repo: es el número que dice si la regla se puede dejar encendida.
   */
  it('variables no declaradas (L1) en los archivos más grandes, y cuántas salen en todo el repo', async () => {
    const index = new SymbolIndex();
    await scanRoots([{ path: root!, layer: LAYER }], index, SCAN);
    const api = { plugins: () => [], index } as unknown as HostApi;

    const archivos = [...index.allFiles()]
      .map((f) => {
        const p = decodeURIComponent(f.uri.replace(/^file:\/\/\//, '').replace(/%20/g, ' '));
        let size = 0;
        try {
          size = fs.statSync(p).size;
        } catch {
          /* fuera del disco: se saltea */
        }
        return { uri: f.uri, path: p, size };
      })
      .filter((f) => f.size > 0 && f.size <= SCAN.maxFileSizeKB * 1024)
      .sort((a, b) => b.size - a.size);

    let peor = 0;
    for (const f of archivos.slice(0, 5)) {
      const text = readPrgSync(f.path);
      const parsed = parsePrg(text, f.uri);
      const t0 = Date.now();
      const d = undeclaredVariableDiagnostics(f.uri, text, parsed, api);
      const ms = Date.now() - t0;
      peor = Math.max(peor, ms);
      console.log(`${path.basename(f.path)}  ${(f.size / 1024).toFixed(0)} KB  L1 ${ms} ms  (${d.length} avisos)`);
    }
    console.log(`peor caso: ${peor} ms (presupuesto de diagnósticos al editar: 300 ms)`);
    expect(peor).toBeLessThanOrEqual(300);

    let avisos = 0;
    let conAviso = 0;
    for (const f of archivos) {
      let d;
      try {
        const text = readPrgSync(f.path);
        d = undeclaredVariableDiagnostics(f.uri, text, parsePrg(text, f.uri), api);
      } catch {
        continue;
      }
      avisos += d.length;
      if (d.length) conAviso++;
    }
    console.log(`L1 en todo el repo: ${avisos} avisos en ${conAviso} de ${archivos.length} archivos`);
    expect(archivos.length).toBeGreaterThan(0);
  }, 600_000);

  /**
   * P3.4: estas reglas corren en cada recálculo de diagnósticos, así que entran en el
   * presupuesto de «al editar» (300 ms). N7 resuelve identificadores, que es lo caro: el filtro del
   * índice (`maybeDeprecated`) tiene que dejar afuera casi todos antes de pagar la resolución.
   */
  it('usos obsoletos (N7), locales sin usar (L2), métodos largos (S138) y anidamiento (S134) en los archivos más grandes', async () => {
    const index = new SymbolIndex();
    await scanRoots([{ path: root!, layer: LAYER }], index, SCAN);
    const resolver = new Resolver(index, () => [], () => ({}) as HostApi);
    const api = { plugins: () => [], index } as unknown as HostApi;

    const archivos = [...index.allFiles()]
      .map((f) => {
        const p = decodeURIComponent(f.uri.replace(/^file:\/\/\//, '').replace(/%20/g, ' '));
        let size = 0;
        try {
          size = fs.statSync(p).size;
        } catch {
          /* fuera del disco: se saltea */
        }
        return { uri: f.uri, path: p, size };
      })
      .filter((f) => f.size > 0 && f.size <= SCAN.maxFileSizeKB * 1024)
      .sort((a, b) => b.size - a.size);

    let peorN7 = 0;
    let peorL2 = 0;
    let peorS138 = 0;
    let peorS134 = 0;
    for (const f of archivos.slice(0, 5)) {
      const text = readPrgSync(f.path);
      const parsed = parsePrg(text, f.uri);

      const t0 = Date.now();
      const l2 = unusedLocalDiagnostics(f.uri, text, parsed, api);
      const msL2 = Date.now() - t0;

      const t1 = Date.now();
      const ctx = buildCursorContext(f.uri, text, parsed, { line: 0, character: 0 }, index, LAYER);
      const n7 = deprecatedUseDiagnostics(ctx, resolver);
      const msN7 = Date.now() - t1;

      const t2 = Date.now();
      const s138 = longMethodDiagnostics(f.uri, text, parsed, api);
      const msS138 = Date.now() - t2;

      const t3 = Date.now();
      const s134 = deepNestingDiagnostics(f.uri, text, parsed, api);
      const msS134 = Date.now() - t3;

      peorL2 = Math.max(peorL2, msL2);
      peorN7 = Math.max(peorN7, msN7);
      peorS138 = Math.max(peorS138, msS138);
      peorS134 = Math.max(peorS134, msS134);
      console.log(
        `${path.basename(f.path)}  ${(f.size / 1024).toFixed(0)} KB  L2 ${msL2} ms (${l2.length})  N7 ${msN7} ms (${n7.length})  S138 ${msS138} ms (${s138.length})  S134 ${msS134} ms (${s134.length})`,
      );
    }
    console.log(
      `peor caso: L2 ${peorL2} ms, N7 ${peorN7} ms, S138 ${peorS138} ms, S134 ${peorS134} ms (presupuesto al editar: 300 ms)`,
    );
    expect(peorL2 + peorN7 + peorS138 + peorS134).toBeLessThanOrEqual(300);
    expect(archivos.length).toBeGreaterThan(0);
  }, 600_000);
});
