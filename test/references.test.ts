import { beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { SymbolIndex, LayerInfo } from '../src/core/index/symbolIndex';
import { parsePrg } from '../src/core/parser/prgParser';
import { readPrgSync } from '../src/core/text/encoding';
import { pathToUri } from '../src/core/uri';
import { buildCursorContext, Resolver } from '../src/core/features/resolve';
import { findReferences } from '../src/core/features/references';
import { documentHighlights } from '../src/core/features/documentHighlight';
import { incomingCalls, outgoingCalls, prepareCallHierarchy } from '../src/core/features/callHierarchy';
import type { HostApi, VfpPlugin } from '../src/core/plugin';
import { FIXTURES, posOf } from './helpers';

const WS: LayerInfo = { id: 'ws', label: 'base', priority: 0, role: 'source' };
const MISC: LayerInfo = { id: 'misc', label: 'misc', priority: 1, role: 'source' };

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
    const p = path.join(FIXTURES, dir, f);
    if (!/\.prg$/i.test(f)) {
      index.addAuxFile(p, layer);
      continue;
    }
    const text = readPrgSync(p);
    const uri = pathToUri(p);
    texts.set(uri, text);
    texts.set(`${dir}/${f}`, text);
    index.upsert({ uri, parsed: parsePrg(text, uri), layer });
  }
}

beforeAll(() => {
  load('base', WS);
  load('misc', MISC);
});

function ctxAt(rel: string, needle: string, occurrence = 1, delta = 0) {
  const text = texts.get(rel)!;
  const uri = pathToUri(path.join(FIXTURES, rel));
  const parsed = parsePrg(text, uri);
  return buildCursorContext(uri, text, parsed, posOf(text, needle, occurrence, delta), index, WS);
}

const nombres = (locs: { uri: string }[]) => [...new Set(locs.map((l) => path.basename(l.uri)))].sort();

describe('find references', () => {
  it('una clase: los AS y los OF, sin su propia declaración', async () => {
    const ctx = ctxAt('base/ColaboradorListaDinamica.prg', 'define class ColaboradorListaDinamica', 1, 'define class '.length + 1);
    const target = resolver.resolveAt(ctx)!;
    const refs = await findReferences(target, api, false);
    expect(nombres(refs.exact)).toContain('ComboListaDinamica.prg');
    // La declaración propia no se cuenta cuando includeDeclaration es false.
    const propia = refs.exact.filter((l) => l.uri === ctx.uri && l.range.start.line === ctx.position.line);
    expect(propia).toHaveLength(0);
  });

  it('con includeDeclaration suma la declaración', async () => {
    const ctx = ctxAt('base/ColaboradorListaDinamica.prg', 'define class ColaboradorListaDinamica', 1, 'define class '.length + 1);
    const target = resolver.resolveAt(ctx)!;
    const conDecl = await findReferences(target, api, true);
    const sinDecl = await findReferences(target, api, false);
    expect(conDecl.exact.length).toBe(sinDecl.exact.length + 1);
  });

  it('un método: solo los receptores de su jerarquía', async () => {
    const ctx = ctxAt('base/ComboListaDinamica.prg', 'function ObtenerColaborador', 1, 'function '.length + 1);
    const target = resolver.resolveAt(ctx)!;
    const refs = await findReferences(target, api, false);
    for (const l of refs.exact) expect(path.basename(l.uri)).toBe('ComboListaDinamica.prg');
  });

  it('un plugin puede dejar archivos afuera de la búsqueda', async () => {
    const ctx = ctxAt('base/ColaboradorListaDinamica.prg', 'define class ColaboradorListaDinamica', 1, 'define class '.length + 1);
    const target = resolver.resolveAt(ctx)!;
    const todos = await findReferences(target, api, false);
    plugins = [{ id: 'x', excludeFromSearch: (uri) => uri.toLowerCase().includes('combolistadinamica') }];
    const filtrado = await findReferences(target, api, false);
    plugins = [];
    expect(nombres(todos.exact)).toContain('ComboListaDinamica.prg');
    expect(nombres(filtrado.exact)).not.toContain('ComboListaDinamica.prg');
  });
});

describe('document highlight', () => {
  it('distingue escritura de lectura en una propiedad', async () => {
    const ctx = ctxAt('base/ComboListaDinamica.prg', 'this.oColaborador = toColaborador', 1, 'this.'.length);
    const hl = await documentHighlights(ctx, api);
    const kinds = new Set(hl.map((h) => h.kind));
    // 2 = Read, 3 = Write.
    expect(kinds.has(3)).toBe(true);
    expect(hl.length).toBeGreaterThan(1);
  });

  it('una local se resalta solo dentro de su método', async () => {
    const texto = texts.get('misc/NoteTrampa.prg')!;
    const ctx = ctxAt('misc/NoteTrampa.prg', 'lcX = Sumar', 1);
    const hl = await documentHighlights(ctx, api);
    const metodo = posOf(texto, 'function Llamadas', 1).line;
    for (const h of hl) expect(h.range.start.line).toBeGreaterThanOrEqual(metodo);
  });

  it('this no se resalta', async () => {
    const ctx = ctxAt('base/ComboListaDinamica.prg', 'this.LiberarColaborador()', 1);
    expect(await documentHighlights(ctx, api)).toEqual([]);
  });
});

describe('call hierarchy', () => {
  it('prepara el método bajo el cursor y encuentra quién lo llama', async () => {
    const ctx = ctxAt('base/ComboListaDinamica.prg', 'function LiberarColaborador', 1, 'function '.length + 1);
    const [item] = prepareCallHierarchy(ctx, api);
    expect(item.name).toBe('LiberarColaborador');
    const entrantes = await incomingCalls(item, api);
    expect(entrantes.map((c) => c.from.name)).toContain('InyectarColaborador');
  });

  it('las salientes son las llamadas resueltas sin heurística', async () => {
    const ctx = ctxAt('base/ComboListaDinamica.prg', 'function InyectarColaborador', 1, 'function '.length + 1);
    const [item] = prepareCallHierarchy(ctx, api);
    const salientes = await outgoingCalls(item, api);
    expect(salientes.map((c) => c.to.name)).toContain('LiberarColaborador');
  });

  it('sobre algo que no es llamable no prepara nada', async () => {
    const ctx = ctxAt('base/ComboListaDinamica.prg', 'oColaborador = null', 1);
    expect(prepareCallHierarchy(ctx, api)).toEqual([]);
  });
});
