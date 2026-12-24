import { beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { InlayHintKind } from 'vscode-languageserver-types';
import { SymbolIndex, LayerInfo } from '../src/core/index/symbolIndex';
import { parsePrg } from '../src/core/parser/prgParser';
import { readPrgSync } from '../src/core/text/encoding';
import { pathToUri } from '../src/core/uri';
import { buildCursorContext, Resolver } from '../src/core/features/resolve';
import { inlayHints } from '../src/core/features/inlayHints';
import { codeLenses } from '../src/core/features/codeLens';
import type { HostApi, VfpPlugin } from '../src/core/plugin';
import { FIXTURES } from './helpers';

const WS: LayerInfo = { id: 'ws', label: 'base', priority: 0, role: 'source' };
const PROD: LayerInfo = { id: 'prod', label: 'producto', priority: 1, role: 'source' };

const index = new SymbolIndex();
const texts = new Map<string, string>();
let plugins: VfpPlugin[] = [];
const resolver = new Resolver(index, () => plugins, () => api);
const api = {
  index,
  resolver,
  plugins: () => plugins,
  getText: async (uri: string) => texts.get(uri),
} as unknown as HostApi;

function load(dir: string, layer: LayerInfo): void {
  for (const f of fs.readdirSync(path.join(FIXTURES, dir))) {
    if (!/\.prg$/i.test(f)) continue;
    const p = path.join(FIXTURES, dir, f);
    const text = readPrgSync(p);
    const uri = pathToUri(p);
    texts.set(uri, text);
    texts.set(`${dir}/${f}`, text);
    index.upsert({ uri, parsed: parsePrg(text, uri), layer });
  }
}

beforeAll(() => {
  load('base', WS);
  load('productoA', PROD);
  load('productoB', PROD);
  load('productoC', PROD);
});

const uriOf = (rel: string) => pathToUri(path.join(FIXTURES, rel));

function ctxOf(rel: string) {
  const text = texts.get(rel)!;
  const uri = uriOf(rel);
  return buildCursorContext(uri, text, parsePrg(text, uri), { line: 0, character: 0 }, index, WS);
}

const lineOf = (rel: string, needle: string): number =>
  texts.get(rel)!.split(/\r\n|\n/).findIndex((l) => l.includes(needle));

const TODO = { start: { line: 0, character: 0 }, end: { line: 9_999, character: 0 } };
const labelOf = (h: { label: string | { value: string }[] }): string =>
  typeof h.label === 'string' ? h.label : h.label.map((p) => p.value).join('');

describe('inlay hints', () => {
  const rel = 'base/ComboListaDinamica.prg';

  it('tipo deducido después del lado izquierdo de una asignación', () => {
    const hints = inlayHints(ctxOf(rel), TODO, { types: true, parameterNames: false }, api);
    const byLine = hints.map((h) => `${h.position.line}:${labelOf(h)}`);
    // `loColaborador = this.ObtenerColaborador()`: el tipo sale del `as` del método.
    expect(byLine).toContain(`${lineOf(rel, 'loColaborador = this.ObtenerColaborador()')}:: ColaboradorListaDinamica`);
    // `loItem = loColeccion.Item[ nItem ]`: el tipo sale del `local … as` de la variable.
    expect(byLine).toContain(`${lineOf(rel, 'loItem = loColeccion.Item[ nItem ]')}:: ItemOpcionListaDinamica`);
    expect(hints.every((h) => h.kind === InlayHintKind.Type)).toBe(true);
  });

  it('el hint va al final del lado izquierdo y lleva la ubicación de la clase', () => {
    const hints = inlayHints(ctxOf(rel), TODO, { types: true, parameterNames: false }, api);
    const line = lineOf(rel, 'loColaborador = this.ObtenerColaborador()');
    const h = hints.find((x) => x.position.line === line)!;
    expect(h.position.character).toBe('\t\tloColaborador'.length);
    const parts = h.label as { value: string; location?: { uri: string } }[];
    expect(parts[1].location!.uri).toBe(uriOf('base/ColaboradorListaDinamica.prg'));
  });

  it('nada si no se deduce el tipo, y nada fuera del rango pedido', () => {
    const ctx = ctxOf(rel);
    const hints = inlayHints(ctx, TODO, { types: true, parameterNames: false }, api);
    // `lcRetorno = ""` es una cadena: no hay clase que mostrar.
    expect(hints.some((h) => h.position.line === lineOf(rel, 'lcRetorno = ""'))).toBe(false);
    const line = lineOf(rel, 'loColaborador = this.ObtenerColaborador()');
    const uno = inlayHints(ctx, { start: { line, character: 0 }, end: { line, character: 0 } }, { types: true, parameterNames: false }, api);
    expect(uno).toHaveLength(1);
  });

  it('nombre de parámetro solo con la configuración activa y con el método resuelto sin heurística', () => {
    const ctx = ctxOf(rel);
    expect(inlayHints(ctx, TODO, { types: false, parameterNames: false }, api)).toEqual([]);
    const params = inlayHints(ctx, TODO, { types: false, parameterNames: true }, api)
      .filter((h) => h.kind === InlayHintKind.Parameter)
      .map((h) => `${h.position.line}:${labelOf(h)}`);
    const llamada = lineOf(rel, 'loColaborador.ObtenerColeccion( tcEntidad, tcAtributo, this.lEstoyEnUnListado )');
    // El receptor tiene tipo declarado: se anotan los parámetros que no se llaman igual que el argumento.
    expect(params).toContain(`${llamada}:tlListado:`);
    expect(params.some((p) => p.startsWith(`${llamada}:tcEntidad:`))).toBe(false); // el argumento ya se llama así
    // `loColaborador as Object` en DespuesDeSerializar: receptor sin clase, no se anota.
    expect(params.some((p) => p.startsWith(`${lineOf(rel, 'loColaborador.ObtenerPropiedadesSerializadas')}:`))).toBe(false);
  });
});

describe('code lens', () => {
  const parsedOf = (rel: string) => parsePrg(texts.get(rel)!, uriOf(rel));

  it('subclases sobre la clase y overrides sobre el método', () => {
    const lenses = codeLenses(parsedOf('base/ColaboradorListaDinamica.prg'), api);
    const titles = lenses.map((l) => l.command!.title);
    expect(titles).toContain('3 subclases'); // productoA, productoB y productoC
    expect(titles).toContain('3 overrides');
    const sub = lenses.find((l) => l.command!.title === '3 subclases')!;
    expect(sub.command!.command).toBe('asistenteVfp.showLocations');
    expect((sub.command!.arguments![2] as { uri: string }[]).map((l) => path.basename(l.uri)).sort()).toEqual([
      'ProductoA_ColaboradorListaDinamica.prg',
      'ProductoB_ColaboradorListaDinamica.prg',
      'ProductoC_ColaboradorListaDinamica.prg',
    ]);
  });

  it('"redefine Padre.Metodo" en la subclase, con el comando que pide el host', () => {
    const lenses = codeLenses(parsedOf('productoA/ProductoA_ColaboradorListaDinamica.prg'), api, 'miEditor.verUbicaciones');
    const redefine = lenses.find((l) => /redefine/.test(l.command!.title))!;
    expect(redefine.command!.title).toContain('redefine ColaboradorListaDinamica.ObtenerConcepto');
    expect(redefine.command!.command).toBe('miEditor.verUbicaciones');
  });

  it('una clase sin herencia ni plugin no deja lens', () => {
    const lenses = codeLenses(parsedOf('base/ComboListaDinamica.prg'), api);
    expect(lenses.some((l) => l.command!.title.includes('subclase'))).toBe(false);
  });

  it('el gancho del plugin suma texto propio al título de la clase', () => {
    plugins = [{ id: 'prueba', codeLens: (cls) =>(cls.decl.name === 'ColaboradorListaDinamica' ? ['creada por la fábrica'] : undefined) }];
    try {
      const titles = codeLenses(parsedOf('base/ColaboradorListaDinamica.prg'), api).map((l) => l.command!.title);
      expect(titles).toContain('3 subclases · creada por la fábrica');
    } finally {
      plugins = [];
    }
  });
});
