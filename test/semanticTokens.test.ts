import { beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { SymbolIndex, LayerInfo } from '../src/core';
import { parsePrg } from '../src/core';
import { readPrgSync } from '../src/core';
import { pathToUri } from '../src/core';
import { buildCursorContext, Resolver } from '../src/core';
import { encodeTokens, SemToken, semanticTokens, SEMANTIC_TOKEN_TYPES, tokensDelta } from '../src/core';
import type { Connection } from 'vscode-languageserver';
import type { HostApi, VfpPlugin } from '../src/core';
import { LspHost } from '../src/core';
import { FIXTURES, posOf } from './helpers';

const WS: LayerInfo = { id: 'ws', label: 'base', priority: 0, role: 'source' };
const MISC: LayerInfo = { id: 'misc', label: 'misc', priority: 1, role: 'source' };

const index = new SymbolIndex();
const resolver = new Resolver(index, () => [], () => ({}) as HostApi);
const texts = new Map<string, string>();

function load(dir: string, layer: LayerInfo): void {
  for (const f of fs.readdirSync(path.join(FIXTURES, dir))) {
    const p = path.join(FIXTURES, dir, f);
    if (!/\.prg$/i.test(f)) {
      index.addAuxFile(p, layer);
      continue;
    }
    const text = readPrgSync(p);
    const uri = pathToUri(p);
    texts.set(`${dir}/${f}`, text);
    index.upsert({ uri, parsed: parsePrg(text, uri), layer });
  }
}

beforeAll(() => {
  load('base', WS);
  load('misc', MISC);
});

/** Todos los tokens de un fixture (o de un texto a medida), listos para buscar por posición. */
function tokensOf(rel: string, override?: string, range?: { start: { line: number; character: number }; end: { line: number; character: number } }) {
  const text = override ?? texts.get(rel)!;
  const uri = pathToUri(path.join(FIXTURES, rel));
  const parsed = parsePrg(text, uri);
  const ctx = buildCursorContext(uri, text, parsed, { line: 0, character: 0 }, index, WS);
  return { text, tokens: semanticTokens(ctx, resolver, range) };
}

/** El token que empieza en la n-ésima aparición de `needle` (con `delta` para caer sobre la palabra). */
function tokenAt(text: string, tokens: SemToken[], needle: string, occurrence = 1, delta = 0): SemToken | undefined {
  const pos = posOf(text, needle, occurrence, delta);
  return tokens.find((t) => t.line === pos.line && t.char === pos.character);
}

describe('semantic tokens: declaraciones', () => {
  it('la clase, su padre y sus miembros', () => {
    const { text, tokens } = tokensOf('base/ComboListaDinamica.prg');

    const cls = tokenAt(text, tokens, 'define class ComboListaDinamica', 1, 'define class '.length)!;
    expect(cls.type).toBe('class');
    expect(cls.modifiers).toContain('declaration');

    // El padre en `as X` se colorea como clase, pero no es una declaración.
    const parent = tokenAt(text, tokens, 'as ComboServicio of', 1, 'as '.length)!;
    expect(parent.type).toBe('class');
    expect(parent.modifiers).not.toContain('declaration');

    const metodo = tokenAt(text, tokens, 'function InyectarColaborador', 1, 'function '.length)!;
    expect(metodo.type).toBe('method');
    expect(metodo.modifiers).toContain('declaration');

    const prop = tokenAt(text, tokens, 'oColaborador = null', 1)!;
    expect(prop.type).toBe('property');
    expect(prop.modifiers).toContain('declaration');
  });
});

describe('semantic tokens: usos resueltos', () => {
  it('propiedad, método y parámetro', () => {
    const { text, tokens } = tokensOf('base/ComboListaDinamica.prg');

    expect(tokenAt(text, tokens, 'this.oColaborador = toColaborador', 1, 'this.'.length)?.type).toBe('property');
    expect(tokenAt(text, tokens, 'this.LiberarColaborador()', 1, 'this.'.length)?.type).toBe('method');
    expect(tokenAt(text, tokens, 'this.oColaborador = toColaborador', 1, 'this.oColaborador = '.length)?.type).toBe('parameter');
  });

  it('_Screen es una variable de sistema', () => {
    const { text, tokens } = tokensOf('base/ComboListaDinamica.prg');
    const t = tokenAt(text, tokens, '_Screen.app.CrearPorProducto', 1)!;
    expect(t.type).toBe('variable');
    expect(t.modifiers).toContain('defaultLibrary');
  });

  it('un miembro de receptor desconocido no se colorea', () => {
    // `goGlobal` no lo conoce el núcleo: sin certeza, no se afirma nada con un color.
    const { text, tokens } = tokensOf('base/ComboListaDinamica.prg');
    expect(tokenAt(text, tokens, 'goGlobal.Errores.LevantarExcepcion', 1)).toBeUndefined();
    expect(tokenAt(text, tokens, 'goGlobal.Errores.LevantarExcepcion', 1, 'goGlobal.'.length)).toBeUndefined();
  });
});

describe('semantic tokens: modificadores', () => {
  it('[Obsoleto] marca la declaración y los usos', () => {
    const { text, tokens } = tokensOf('misc/NoteTrampa.prg');
    const decl = tokenAt(text, tokens, 'function Sumar(', 1, 'function '.length)!;
    expect(decl.modifiers).toContain('deprecated');
    expect(decl.modifiers).toContain('declaration');
  });

  it('las constantes #define son readonly', () => {
    const src = ['#define MAX_FILAS 100', '', 'function Usar', '\tlocal lnX', '\tlnX = MAX_FILAS', 'endfunc', ''].join('\r\n');
    const { text, tokens } = tokensOf('misc/Firmas.prg', src);
    const decl = tokenAt(text, tokens, 'MAX_FILAS', 1)!;
    expect(decl.modifiers).toContain('readonly');
    expect(decl.modifiers).toContain('declaration');
  });
});

describe('semantic tokens: qué no se colorea', () => {
  it('ni strings, ni comentarios, ni palabras de control', () => {
    const { text, tokens } = tokensOf('base/ComboListaDinamica.prg');
    // El literal de una fábrica del framework: el núcleo no conoce esa llamada, así que no afirma nada.
    // Lo resuelve el plugin, con su `stringResolver`.
    expect(tokenAt(text, tokens, '"ColaboradorListaDinamica"', 1, 1)).toBeUndefined();
    // `if` / `endif` son del lenguaje.
    const ifPos = posOf(text, 'if vartype( this.oColaborador ) # "O"', 1);
    expect(tokens.find((t) => t.line === ifPos.line && t.char === ifPos.character)).toBeUndefined();
  });

  it('nada dentro de un bloque de comentarios', () => {
    const { text, tokens } = tokensOf('base/ComboListaDinamica.prg');
    const pos = posOf(text, '&& Dominio COMBOLISTADINAMICA', 1, 3);
    expect(tokens.some((t) => t.line === pos.line && t.char >= pos.character)).toBe(false);
  });
});

describe('semantic tokens: literales que nombran una clase', () => {
  it('createobject("X") colorea el literal, sin las comillas', () => {
    const src = ['function Usar', '	local loX', '	loX = createobject( "ComboListaDinamica" )', 'endfunc', ''].join('\r\n');
    const { text, tokens } = tokensOf('misc/Firmas.prg', src);
    const t = tokenAt(text, tokens, '"ComboListaDinamica"', 1, 1)!;
    expect(t.type).toBe('class');
    expect(t.length).toBe('ComboListaDinamica'.length);
  });

  it('un literal que no nombra ninguna clase conocida queda sin colorear', () => {
    const src = ['function Usar', '	local loX', '	loX = createobject( "NoExisteEstaClase" )', 'endfunc', ''].join('\r\n');
    const { text, tokens } = tokensOf('misc/Firmas.prg', src);
    expect(tokenAt(text, tokens, '"NoExisteEstaClase"', 1, 1)).toBeUndefined();
  });
});

describe('semantic tokens: /range y codificación', () => {
  it('/range devuelve el mismo tramo que /full', () => {
    const rel = 'base/ComboListaDinamica.prg';
    const { tokens: full } = tokensOf(rel);
    const range = { start: { line: 17, character: 0 }, end: { line: 35, character: 0 } };
    const { tokens: parcial } = tokensOf(rel, undefined, range);
    const esperado = full.filter((t) => t.line >= range.start.line && t.line <= range.end.line);
    expect(parcial).toEqual(esperado);
    expect(parcial.length).toBeGreaterThan(0);
  });

  it('se codifica en 5 enteros por token, con línea y columna relativas', () => {
    const tokens: SemToken[] = [
      { line: 3, char: 10, length: 4, type: 'class', modifiers: [] },
      { line: 3, char: 20, length: 6, type: 'method', modifiers: ['declaration'] },
      { line: 7, char: 2, length: 3, type: 'variable', modifiers: [] },
    ];
    const data = encodeTokens(tokens);
    expect(data).toHaveLength(15);
    expect(data.slice(0, 5)).toEqual([3, 10, 4, SEMANTIC_TOKEN_TYPES.indexOf('class'), 0]);
    // Misma línea: la columna va relativa a la anterior.
    expect(data.slice(5, 10)).toEqual([0, 10, 6, SEMANTIC_TOKEN_TYPES.indexOf('method'), 1]);
    // Línea nueva: la columna vuelve a ser absoluta.
    expect(data.slice(10, 15)).toEqual([4, 2, 3, SEMANTIC_TOKEN_TYPES.indexOf('variable'), 0]);
  });

  it('el delta saltea el prefijo y el sufijo iguales', () => {
    const previo = [0, 0, 4, 0, 0, 1, 2, 3, 1, 0, 2, 0, 5, 2, 0];
    const nuevo = [0, 0, 4, 0, 0, 1, 2, 9, 1, 0, 2, 0, 5, 2, 0];
    expect(tokensDelta(previo, nuevo)).toEqual([{ start: 7, deleteCount: 1, data: [9] }]);
    expect(tokensDelta(previo, previo)).toEqual([]);
  });
});

describe('semantic tokens: archivos que el índice no parsea entero', () => {
  /** Connection mínima: guarda los handlers por nombre. */
  function fakeConnection() {
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const sub = (prefix: string) =>
      new Proxy({}, { get: (_t, prop: string) => (h: (...args: unknown[]) => unknown) => (handlers.set(`${prefix}.${prop}`, h), { dispose: () => undefined }) });
    const base: Record<string, unknown> = {
      console: { log: () => undefined, error: () => undefined, warn: () => undefined, info: () => undefined },
      languages: new Proxy({} as Record<string, unknown>, { get: (t, prop: string) => (t[prop] ??= sub(prop)) }),
      workspace: { getConfiguration: async () => [] },
      window: { createWorkDoneProgress: async () => { throw new Error('sin barra'); } },
      sendDiagnostics: () => undefined,
      listen: () => undefined,
      onRequest: (m: string, h: (...args: unknown[]) => unknown) => handlers.set(String(m), h),
    };
    const connection = new Proxy(base, {
      get: (t, prop: string) => (prop in t ? t[prop] : (h: (...args: unknown[]) => unknown) => (handlers.set(prop, h), { dispose: () => undefined })),
    }) as unknown as Connection;
    return { connection, handlers };
  }

  const FUENTE = ['define class Cosa as Custom', '\toProp = null', '\tfunction Hacer() as Void', '\tendfunc', 'enddefine', ''].join('\r\n');

  async function tokensPorElHost(uri: string) {
    const { connection, handlers } = fakeConnection();
    // El plugin marca como "no parsear" todo lo que esté bajo `generados`, igual que hace un plugin del framework.
    const plugin: VfpPlugin = { id: 'test', parseHint: (p) => (/generados/i.test(p) ? { skip: true } : undefined) };
    const host = new LspHost(connection, { configSection: 'app', plugins: [plugin] });
    host.start();
    await handlers.get('onDidOpenTextDocument')!({ textDocument: { uri, languageId: 'foxpro', version: 1, text: FUENTE } });
    return (await handlers.get('semanticTokens.on')!({ textDocument: { uri } })) as { data: number[] };
  }

  it('un archivo normal se colorea', async () => {
    const r = await tokensPorElHost('file:///c:/x/cosa.prg');
    expect(r.data.length).toBeGreaterThan(0);
  });

  it('uno más grande que index.maxFileSizeKB tampoco: el índice solo le lee los encabezados', async () => {
    // 512 KB es el default de `maxFileSizeKB`. Son los archivos que rompían el presupuesto de /range.
    const grande = FUENTE + '\r\n' + '*' + 'x'.repeat(600 * 1024);
    const { connection, handlers } = fakeConnection();
    const host = new LspHost(connection, { configSection: 'app' });
    host.start();
    await handlers.get('onDidOpenTextDocument')!({ textDocument: { uri: 'file:///c:/x/grande.prg', languageId: 'foxpro', version: 1, text: grande } });
    const r = (await handlers.get('semanticTokens.on')!({ textDocument: { uri: 'file:///c:/x/grande.prg' } })) as { data: number[] };
    expect(r.data).toEqual([]);
  });

  it('uno que el plugin manda saltear, no', async () => {
    // El color sería a medias de todos modos: el índice no tiene los símbolos de ese archivo.
    const r = await tokensPorElHost('file:///c:/x/generados/gen_cosa.prg');
    expect(r.data).toEqual([]);
  });
});

describe('semantic tokens: comentarios que continúan', () => {
  it('pinta las líneas que siguen a un comentario terminado en `;`, y no la primera ni el código', () => {
    const texto = '\tNOTE\t[Contrato] Resumen. ;\r\n\t\tParametros: ;\r\n\t\t\ttcA - Descripcion.\r\n\tx = 1\r\n* suelto\r\n';
    const { tokens } = tokensOf('base/Nota.prg', texto);
    expect(tokens.filter((t) => t.type === 'comment')).toEqual([
      { line: 1, char: 2, length: 'Parametros: ;'.length, type: 'comment', modifiers: [] },
      { line: 2, char: 3, length: 'tcA - Descripcion.'.length, type: 'comment', modifiers: [] },
    ]);
  });
});
