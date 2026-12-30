import { beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { SymbolIndex, LayerInfo } from '../src/core';
import { parsePrg } from '../src/core';
import { readPrgSync, splitLines } from '../src/core';
import { pathToUri } from '../src/core';
import { Resolver } from '../src/core';
import { noteDiagnostics, reclassifyNoteDiagnostics, type NoteSettings } from '../src/core';
import { argumentDiagnostics } from '../src/core';
import { undeclaredVariableDiagnostics } from '../src/core';
import { suppressionsOf } from '../src/core';
import { deprecatedUseDiagnostics } from '../src/core';
import { unusedLocalDiagnostics } from '../src/core';
import { longMethodDiagnostics } from '../src/core';
import { missingThisDiagnostics } from '../src/core';
import { deepNestingDiagnostics } from '../src/core';
import { buildCursorContext } from '../src/core';
import type { ParseDiagnostic } from '../src/core';
import { toLspDiagnostic } from '../src/core';
import type { HostApi, VfpPlugin } from '../src/core';
import { CORE_RULES, RuleRegistry } from '../src/core';
import { coreRuleContext, FIXTURES } from './helpers';

const WS: LayerInfo = { id: 'ws', label: 'ws', priority: 0, role: 'source' };
const index = new SymbolIndex();
const resolver = new Resolver(index, () => [], () => ({}) as HostApi);
const api = { plugins: () => [] as VfpPlugin[], index } as unknown as HostApi;
/** Todas las reglas encendidas: el guardián tiene que ver todos los mensajes. */
const NOTE: NoteSettings = { categories: ['Contrato', 'Gotcha'], requireCategory: true, checkAscii: true, requireOnPublicMethods: true };

/** Un archivo del corpus: los fixtures tal cual, más unos pocos textos armados acá. */
interface Caso {
  uri: string;
  text: string;
}

const corpus: Caso[] = [];

function todosLosPrg(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...todosLosPrg(p));
    else if (/\.prg$/i.test(e.name)) out.push(p);
  }
  return out;
}

beforeAll(() => {
  for (const p of todosLosPrg(FIXTURES)) {
    const uri = pathToUri(p);
    const text = readPrgSync(p);
    corpus.push({ uri, text });
    index.upsert({ uri, parsed: parsePrg(text, uri), layer: WS });
  }
  // D1 tampoco: todos los NOTE huérfanos de los fixtures están dentro de un cuerpo, así que son N4.
  corpus.push({ uri: 'file:///c:/mensajes/Suelto.prg', text: 'NOTE\t[Contrato] Un NOTE que no documenta nada.\r\n\r\nlcSuelto = 1\r\n' });
  // L2 tampoco: las locales de los fixtures se usan todas.
  corpus.push({ uri: 'file:///c:/mensajes/Sobra.prg', text: 'function Sobrante\r\n\tlocal lcUsada, lcQueSobra\r\n\tlcUsada = 1\r\n\treturn lcUsada\r\nendfunc\r\n' });
  // S1 tampoco: ningún fixture tiene directivas de supresión.
  corpus.push({ uri: 'file:///c:/mensajes/Callado.prg', text: '* vfp-disable-next-line\r\nlcAlgo = 1\r\n' });
  // M1 tampoco: ningún fixture llama a un método propio sin `this.`.
  corpus.push({ uri: 'file:///c:/mensajes/SinThis.prg', text: 'define class SinThis as Custom\r\n\tfunction Usar() as Void\r\n\t\tCalcular()\r\n\tendfunc\r\n\tfunction Calcular() as Void\r\n\tendfunc\r\nenddefine\r\n' });
  // S138 tampoco: ningún fixture tiene un método de más de 100 líneas de código, y no vale la pena
  // guardar uno que sí.
  corpus.push({
    uri: 'file:///c:/mensajes/Larga.prg',
    text: ['function Interminable', ...Array.from({ length: 120 }, (_, i) => `\tlnX = ${i}`), 'endfunc', ''].join('\r\n'),
  });
  // S134 tampoco: ningún fixture anida condicionales tan hondo.
  corpus.push({
    uri: 'file:///c:/mensajes/Anidada.prg',
    text: [
      'function Enredada',
      ...Array.from({ length: 5 }, (_, i) => `${'\t'.repeat(i + 1)}if lnX = ${i}`),
      '\t\t\t\t\t\tlnY = 1',
      ...Array.from({ length: 5 }, (_, i) => `${'\t'.repeat(5 - i)}endif`),
      'endfunc',
      '',
    ].join('\r\n'),
  });
  // A1 no sale de ningún fixture: el marcador de Hija.prg es justamente para escribir el caso.
  const hija = path.join(FIXTURES, 'herencia', 'Hija.prg');
  corpus.push({
    uri: pathToUri(hija),
    text: readPrgSync(hija).replace(
      '\t&& AQUI',
      '\tfunction Armar( tcA as String, tnB as Integer, tlC as Boolean ) as Boolean\r\n\t\treturn dodefault( tcA, tnB, tlC )\r\n\tendfunc',
    ),
  });
});

/** Todos los diagnósticos que el núcleo sabe producir sobre un archivo. */
function diagnosticosDe(c: Caso): ParseDiagnostic[] {
  const parsed = parsePrg(c.text, c.uri);
  const lines = splitLines(c.text);
  return [
    ...reclassifyNoteDiagnostics(parsed.diagnostics, parsed),
    ...noteDiagnostics({ uri: c.uri, parsed, layer: WS }, lines, NOTE, index),
    ...argumentDiagnostics(c.uri, c.text, parsed, index, resolver, WS, { types: true, dodefaultArguments: true, assignments: true }),
    ...undeclaredVariableDiagnostics(c.uri, c.text, parsed, api),
    ...unusedLocalDiagnostics(c.uri, c.text, parsed, api),
    ...missingThisDiagnostics(c.uri, c.text, parsed, api),
    ...longMethodDiagnostics(c.uri, c.text, parsed, api),
    ...deepNestingDiagnostics(c.uri, c.text, parsed, api),
    ...deprecatedUseDiagnostics(buildCursorContext(c.uri, c.text, parsed, { line: 0, character: 0 }, index, WS), resolver),
    ...suppressionsOf(lines).diagnostics,
  ];
}

const todos = (): ParseDiagnostic[] => corpus.flatMap(diagnosticosDe);
const codigosEmitidos = (): string[] => [...new Set(todos().map((d) => d.code))].sort();

/**
 * P2.5: el formato de los mensajes. Vale para los que ya están y para los que vengan: una regla nueva
 * que no lo respete rompe acá, en lugar de llegar al panel de problemas escrita de otra manera.
 */
describe('P2.5: formato de los mensajes de diagnóstico', () => {
  it('todos dicen `<Problema>: <detalle>.`', () => {
    const d = todos();
    expect(d.length).toBeGreaterThan(20);
    for (const { code, message } of d) {
      const partes = message.split(': ');
      // Un solo corte: el que separa el problema del detalle.
      expect(partes.length, `${code}: "${message}" tiene que tener un solo ": "`).toBe(2);
      const [problema, detalle] = partes;
      // El problema es una etiqueta corta, no una oración.
      expect(problema.length, `${code}: el problema es muy largo`).toBeLessThanOrEqual(60);
      expect(problema, `${code}: el problema no lleva punto`).not.toContain('.');
      expect(problema.trim(), `${code}: el problema no va vacío`).not.toBe('');
      // El detalle es una sola oración terminada en punto.
      expect(detalle.endsWith('.'), `${code}: "${message}" no termina en punto`).toBe(true);
      expect(/\.\s/.test(message), `${code}: "${message}" tiene más de una oración`).toBe(false);
      // El código lo muestra el editor aparte.
      expect(message, `${code}: el mensaje no nombra el código`).not.toContain(code);
    }
  });

  it('el corpus cubre todas las reglas del núcleo', () => {
    expect(codigosEmitidos()).toEqual(['A1', 'D1', 'D2', 'L1', 'L2', 'M1', 'N0', 'N1', 'N2', 'N3', 'N4', 'N5', 'N6', 'N7', 'S1', 'S134', 'S138', 'T1', 'T2']);
  });
});

/**
 * P3.1: el registro y lo que se emite tienen que decir lo mismo. Es la verificación que pide la spec, y
 * va acá porque el corpus del guardián de P2.5 ya junta todos los diagnósticos que el núcleo sabe emitir.
 */
describe('P3.1: el registro de reglas y lo que se emite', () => {
  it('cada código emitido está registrado, y cada regla del registro se emite', () => {
    const registro = new RuleRegistry(CORE_RULES);
    const emitidos = codigosEmitidos();
    for (const code of emitidos) expect(registro.has(code), `${code} no está en el registro`).toBe(true);
    expect(CORE_RULES.map((r) => r.code).sort()).toEqual(emitidos);
  });

  it('la severidad y el link salen del registro', () => {
    const ctx = coreRuleContext();
    for (const d of todos()) {
      const lsp = toLspDiagnostic(d, undefined, ctx)!;
      expect(lsp, `${d.code} no se publicó`).toBeDefined();
      expect(lsp.codeDescription!.href, `${d.code} sin link`).toBe(
        `https://ejemplo.test/README.md#${ctx.rules.get(d.code)!.docAnchor}`,
      );
    }
  });
});
