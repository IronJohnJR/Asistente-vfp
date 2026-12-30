import { beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import fg from 'fast-glob';
import { SymbolIndex, LayerInfo } from '../src/core/index/symbolIndex';
import { scanRoots } from '../src/core/index/workspaceScanner';
import { VFP_BASE_CLASS_NAMES, VFP_BASE_CLASSES } from '../src/core/model';
import { isPrimitiveType, parsePrg, PRIMITIVE_TYPES } from '../src/core/parser/prgParser';
import { DiagnosticSeverity } from 'vscode-languageserver-types';
import { readPrgSync } from '../src/core/text/encoding';
import { pathToUri } from '../src/core/uri';
import { buildCursorContext, Resolver } from '../src/core/features/resolve';
import { hoverMarkdown } from '../src/core/features/hover';
import { signatureHelp } from '../src/core/features/signatureHelp';
import { nativeFunction, nativeFunctionsWithPrefix, nativeSignature } from '../src/core/data/nativeFunctions';
import { definitionWithLocals, documentSymbols, implementationLocations, typeDefinitionLocations } from '../src/core/features/navigation';
import { documentLinks } from '../src/core/features/documentLinks';
import { addLocalFix, removeSemicolonFix, toLspDiagnostic } from '../src/core/features/diagnostics';
import { undeclaredVariableDiagnostics, UNDECLARED_VARIABLE } from '../src/core/features/undeclaredVariables';
import { ARG_TYPE_MISMATCH, argumentDiagnostics, ASSIGN_TYPE_MISMATCH, DODEFAULT_ARITY, typeGroup } from '../src/core/features/argumentTypes';
import type { HostApi } from '../src/core/plugin';
import type { VfpPlugin } from '../src/core/plugin';
import { coreRuleContext, FIXTURES, loadFixture, posOf } from './helpers';

const WS: LayerInfo = { id: 'ws', label: 'base', priority: 0, role: 'source' };
const MISC: LayerInfo = { id: 'misc', label: 'misc', priority: 1, role: 'source' };
const DOWN = (n: string, i: number): LayerInfo => ({ id: n, label: `${n} (consumidor)`, priority: 1000 + i, role: 'downstream' });

const index = new SymbolIndex();
const resolver = new Resolver(index, () => [], () => ({}) as HostApi);
const texts = new Map<string, string>();

function load(dir: string, layer: LayerInfo): void {
  for (const f of fs.readdirSync(path.join(FIXTURES, dir))) {
    const p = path.join(FIXTURES, dir, f);
    // Los `.h` no se parsean: el índice solo los conoce por nombre (links de `#INCLUDE`).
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
  load('herencia', WS);
  load('productoA', DOWN('productoA', 0));
  load('productoB', DOWN('productoB', 1));
  load('productoC', DOWN('productoC', 2));
});

function ctxAt(rel: string, needle: string, occurrence = 1, delta = 0, override?: string) {
  const text = override ?? texts.get(rel)!;
  const uri = pathToUri(path.join(FIXTURES, rel));
  const parsed = parsePrg(text, uri);
  const position = posOf(text, needle, occurrence, delta);
  return buildCursorContext(uri, text, parsed, position, index, WS);
}

describe('hover', () => {
  it('ObtenerLista muestra categoría, parámetros y retorno', () => {
    const ctx = ctxAt('base/ComboListaDinamica.prg', 'function ObtenerLista', 1, 'function '.length + 2);
    const md = hoverMarkdown(index, resolver.resolveAt(ctx))!;
    expect(md).toContain('**`Generacion`**');
    expect(md).toContain('`tcEntidad` — Entidad del combo');
    expect(md).toContain('`tcAtributo` — Atributo de la entidad.');
    expect(md).toContain('**Retorna** `String`');
  });

  it('clase con jerarquía y subclases de consumidores', () => {
    const ctx = ctxAt('base/ColaboradorListaDinamica.prg', 'define class ColaboradorListaDinamica', 1, 'define class '.length + 1);
    const md = hoverMarkdown(index, resolver.resolveAt(ctx))!;
    expect(md).toContain('ColaboradorListaDinamica → AppSession');
    expect(md).toContain('ProductoA_ColaboradorListaDinamica');
  });

  it('Obsoleto y Ejemplo', () => {
    const ctx = ctxAt('misc/NoteTrampa.prg', 'lcX = Sumar(', 1, 7);
    const md = hoverMarkdown(index, resolver.resolveAt(ctx))!;
    expect(md).toContain('~~Suma dos números.~~');
    expect(md).toContain('**Ejemplo**');
  });
});

describe('signature help', () => {
  it('this.ObtenerLista( resalta tcEntidad y luego tcAtributo', () => {
    const base = texts.get('base/ComboListaDinamica.prg')!;
    const anchor = 'loColaborador = this.ObtenerColaborador()';
    const typed1 = base.replace(anchor, anchor + '\r\n\t\tthis.ObtenerLista( ');
    const ctx1 = ctxAt('base/ComboListaDinamica.prg', 'this.ObtenerLista( ', 1, 'this.ObtenerLista( '.length, typed1);
    const sh1 = signatureHelp(index, resolver, ctx1)!;
    expect(sh1.signatures[0].label).toContain('ObtenerLista( tcEntidad as String, tcAtributo as String )');
    expect(sh1.activeParameter).toBe(0);
    const p0 = sh1.signatures[0].parameters![0];
    expect((p0.documentation as { value: string }).value).toContain('Entidad del combo');

    const typed2 = base.replace(anchor, anchor + '\r\n\t\tthis.ObtenerLista( "CLIENTE", ');
    const ctx2 = ctxAt('base/ComboListaDinamica.prg', 'this.ObtenerLista( "CLIENTE", ', 1, 'this.ObtenerLista( "CLIENTE", '.length, typed2);
    expect(signatureHelp(index, resolver, ctx2)!.activeParameter).toBe(1);
  });

  // P2.2: la completion de argumentos y la ayuda de parámetros resuelven el padre con el mismo
  // `resolveCall`, así que tienen que mostrar el mismo método.
  it('dentro de un dodefault( muestra la firma del método del padre', () => {
    const rel = 'productoA/ProductoA_ColaboradorListaDinamica.prg';
    const ctx = ctxAt(rel, 'dodefault( tcClave )', 1, 'dodefault( '.length);
    const sh = signatureHelp(index, resolver, ctx)!;
    expect(sh.signatures[0].label).toContain('ColaboradorListaDinamica.ObtenerConcepto( tcClave as String )');
    expect(sh.activeParameter).toBe(0);
  });

  it('cuenta comas por nivel, ignora strings y sigue líneas con ;', () => {
    const nested = ctxAt('misc/Firmas.prg', 'Bar( b, c ),  )', 1, 'Bar( b, c ), '.length);
    const sh = signatureHelp(index, resolver, nested)!;
    expect(sh.signatures[0].label).toMatch(/^Foo\(/);
    expect(sh.activeParameter).toBe(2);

    const str = ctxAt('misc/Firmas.prg', 'Foo( "x,y",  )', 1, 'Foo( "x,y", '.length);
    expect(signatureHelp(index, resolver, str)!.activeParameter).toBe(1);

    const cont = ctxAt('misc/Firmas.prg', '\t\t )', 1, 2);
    const shc = signatureHelp(index, resolver, cont)!;
    expect(shc.signatures[0].label).toMatch(/^Foo\(/);
    expect(shc.activeParameter).toBe(1);
  });

  it('una función nativa de VFP sale del catálogo propio, y nunca con receptor', () => {
    const rel = 'base/ColaboradorListaDinamica.prg';
    const needle = 'strtran( lcEntidad, "ADT_", "" )';
    const ctx = ctxAt(rel, needle, 1, 'strtran( lcEntidad, "ADT_", '.length);
    const sh = signatureHelp(index, resolver, ctx, nativeSignature)!;
    expect(sh.signatures[0].label).toMatch(/^STRTRAN\(/);
    expect(sh.activeParameter).toBe(2);
    // Sin el catálogo no hay nada que mostrar: `strtran` no es un método del workspace.
    expect(signatureHelp(index, resolver, ctx)).toBeUndefined();
    // `loX.Strtran(` es un método de una clase, no la función nativa.
    expect(nativeSignature('strtran', true)).toBeUndefined();
    expect(nativeFunction('STRTRAN')?.name).toBe('STRTRAN');
    expect(nativeFunctionsWithPrefix('strt', 10).map((f) => f.name)).toContain('STRTRAN');
  });
});

describe('P2.3 (A1): más argumentos que parámetros en dodefault()', () => {
  const HIJA = 'herencia/Hija.prg';
  /** Escribe un método entero dentro de la clase Hija y devuelve los avisos A1. */
  const avisos = (metodo: string, checks = { types: false, dodefaultArguments: true, assignments: false }) => {
    const text = texts.get(HIJA)!.replace('\t&& AQUI', metodo);
    const uri = pathToUri(path.join(FIXTURES, HIJA));
    return argumentDiagnostics(uri, text, parsePrg(text, uri), index, resolver, WS, checks);
  };
  // Abuela.Armar( tcModo, tnVeces ) recibe dos.
  const TRES = '\tfunction Armar( tcA as String, tnB as Integer, tlC as Boolean ) as Boolean\n\t\treturn dodefault( tcA, tnB, tlC )\n\tendfunc';

  it('avisa, como advertencia y con código A1, cuando se pasan de más', () => {
    const d = avisos(TRES);
    expect(d).toHaveLength(1);
    expect(d[0].code).toBe(DODEFAULT_ARITY);
    expect(d[0].message).toBe('Más argumentos que parámetros: Abuela.Armar recibe 2 y se le pasan 3.');
    // La severidad ya no la pone la regla: sale del registro (P3.1).
    expect(toLspDiagnostic(d[0], undefined, coreRuleContext())!.severity).toBe(DiagnosticSeverity.Warning);
  });

  it('el rango son los argumentos de más', () => {
    const text = texts.get(HIJA)!.replace('\t&& AQUI', TRES);
    const d = avisos(TRES)[0];
    expect(d.range.start).toEqual(posOf(text, 'tlC )', 1));
    expect(d.range.end.character - d.range.start.character).toBe('tlC'.length);
  });

  it('no avisa si se pasan menos o los justos: los que faltan llegan como .F.', () => {
    expect(avisos('\tfunction Armar( tcA as String ) as Boolean\n\t\treturn dodefault( tcA )\n\tendfunc')).toEqual([]);
    expect(avisos('\tfunction Armar( tcA as String, tnB as Integer ) as Boolean\n\t\treturn dodefault( tcA, tnB )\n\tendfunc')).toEqual([]);
    expect(avisos('\tfunction Armar( tcA as String ) as Boolean\n\t\treturn dodefault()\n\tendfunc')).toEqual([]);
  });

  it('no avisa si el padre no se resuelve ni si algún argumento usa una macro', () => {
    expect(avisos('\tfunction Inventado( tcA as String ) as Void\n\t\tdodefault( tcA, tcA, tcA )\n\tendfunc')).toEqual([]);
    expect(avisos('\tfunction Armar( tcA as String ) as Boolean\n\t\treturn dodefault( tcA, tcA, &tcA )\n\tendfunc')).toEqual([]);
    // Fuera de una clase no hay padre.
    const rel = 'misc/Firmas.prg';
    const text = texts.get(rel)!.replace('return tcA + tcB + tcC', 'return dodefault( tcA, tcB, tcC )');
    const uri = pathToUri(path.join(FIXTURES, rel));
    expect(argumentDiagnostics(uri, text, parsePrg(text, uri), index, resolver, MISC, { types: false, dodefaultArguments: true, assignments: false })).toEqual([]);
  });

  it('cada chequeo va con su setting, en el mismo recorrido', () => {
    expect(avisos(TRES, { types: false, dodefaultArguments: false, assignments: false })).toEqual([]);
    // Encendidos los dos, A1 sigue saliendo: comparten el recorrido pero no se pisan.
    expect(avisos(TRES, { types: true, dodefaultArguments: true, assignments: false }).some((d) => d.code === DODEFAULT_ARITY)).toBe(true);
  });
});

describe('P2.4 (L1): variable que el método no declaró', () => {
  const SUELTAS = 'variables/Sueltas.prg';
  const fx = () => loadFixture(SUELTAS);
  /** HostApi mínima: la regla solo la usa para preguntar si el archivo se edita a mano. */
  const apiCon = (plugins: VfpPlugin[] = []): HostApi => ({ plugins: () => plugins, index }) as unknown as HostApi;
  const avisos = (plugins?: VfpPlugin[]) => {
    const { text, uri } = fx();
    return undeclaredVariableDiagnostics(uri, text, parsePrg(text, uri), apiCon(plugins));
  };
  const nombreEn = (needle: string, occurrence = 1) => {
    const { line } = posOf(fx().text, needle, occurrence);
    return avisos().filter((d) => d.range.start.line === line);
  };

  it('avisa una vez por nombre, como información y con código L1', () => {
    const d = avisos();
    expect(d.map((x) => fx().text.split(/\r\n|\n/)[x.range.start.line].trim())).toEqual([
      'lnTotal = 0',
      'lcOtro = tcModo',
      'store 0 to lnA, lnB',
      'store 0 to lnA, lnB',
      'for lnI = 1 to 10',
      'lcProcedimiento = "sí"',
    ]);
    const primero = d[0];
    expect(primero.code).toBe(UNDECLARED_VARIABLE);
    expect(primero.message).toBe('Variable no declarada: lnTotal no está en local, lparameters ni parameters del método.');
    expect(toLspDiagnostic(primero, undefined, coreRuleContext())!.severity).toBe(DiagnosticSeverity.Information);
    // El rango es el nombre, no la línea entera.
    expect(primero.range.start).toEqual(posOf(fx().text, 'lnTotal = 0'));
    expect(primero.range.end.character - primero.range.start.character).toBe('lnTotal'.length);
    // `store … to a, b` avisa por los dos; `for x =` por la variable de control.
    expect(avisos().filter((x) => /lnA|lnB|lnI/.test(x.message))).toHaveLength(3);
  });

  it('no avisa por un miembro, por un prefijo que no es de la convención, ni fuera de un método', () => {
    expect(nombreEn('this.oItem = 1')).toEqual([]);
    expect(nombreEn('loObj.nX = 2')).toEqual([]);
    expect(nombreEn('.oItem = 3')).toEqual([]);
    for (const n of ['total = 1', 'theValue = 2', 'pcSuelta = 3', 'gcSuelta = 4', 'lntotal = 5']) expect(nombreEn(n)).toEqual([]);
    expect(nombreEn('lcArchivo = "no avisa"')).toEqual([]);
  });

  it('local, private, public, lparameters, los parámetros y dimension cuentan como declarados', () => {
    for (const n of ['lcTexto = tcModo', 'pcDato = tcModo', 'gcDato = tcModo', 'laLista[1] = tcModo', 'tcModo = "otro"']) {
      expect(nombreEn(n)).toEqual([]);
    }
  });

  it('una línea con macro no se analiza: no se sabe a qué se le asigna', () => {
    expect(nombreEn('lnDesdeMacro = &lcQue')).toEqual([]);
  });

  it('el quick fix agrega el nombre al local que ya existe', () => {
    const { text, uri } = fx();
    const fix = addLocalFix(uri, toLspDiagnostic(avisos()[0], undefined, coreRuleContext())!)!;
    expect(fix.title).toBe('Declarar lnTotal como local');
    const edit = fix.edit!.changes![uri][0];
    expect(edit.newText).toBe(', lnTotal');
    expect(edit.range.start).toEqual(posOf(text, 'local lcTexto', 1, 'local lcTexto'.length));
  });

  it('sin local previo, el quick fix escribe la línea después de lparameters', () => {
    const { text, uri } = fx();
    const d = avisos().find((x) => x.message.includes('lcOtro'))!;
    const edit = addLocalFix(uri, toLspDiagnostic(d, undefined, coreRuleContext())!)!.edit!.changes![uri][0];
    expect(edit.newText).toBe('\t\tlocal lcOtro\n');
    expect(edit.range.start).toEqual({ line: posOf(text, 'lcOtro = tcModo').line, character: 0 });
    // Y si no hay ni lparameters, antes de la primera sentencia del cuerpo.
    const bucle = avisos().find((x) => x.message.includes('lnI'))!;
    const otro = addLocalFix(uri, toLspDiagnostic(bucle, undefined, coreRuleContext())!)!.edit!.changes![uri][0];
    expect(otro.range.start).toEqual({ line: posOf(text, 'for lnI = 1 to 10').line, character: 0 });
  });

  it('un archivo que nadie edita a mano no se analiza', () => {
    expect(avisos([{ id: 'falso', readOnly: () => 'código generado' }])).toEqual([]);
  });
});

describe('H5: tipo de argumento frente al AS del parámetro', () => {
  const rel = 'misc/TiposArgumento.prg';
  const diags = () => {
    const text = texts.get(rel)!;
    const uri = pathToUri(path.join(FIXTURES, rel));
    return argumentDiagnostics(uri, text, parsePrg(text, uri), index, resolver, MISC, { types: true, dodefaultArguments: false, assignments: false });
  };
  const lineOf = (needle: string) => posOf(texts.get(rel)!, needle).line;
  const at = (line: number) => diags().filter((d) => d.range.start.line === line);

  it('literales y variables con AS que no coinciden: información con código propio', () => {
    const all = diags();
    expect(all.every((d) => d.code === ARG_TYPE_MISMATCH)).toBe(true);
    // P1.6: información, no advertencia, para que el aviso no tape los errores. Lo decide el registro.
    const ctx = coreRuleContext();
    expect(all.map((d) => toLspDiagnostic(d, undefined, ctx)!.severity)).toEqual(all.map(() => DiagnosticSeverity.Information));
    // Y el código del aviso es un link a su fila del README.
    expect(toLspDiagnostic(all[0], undefined, ctx)!.codeDescription!.href).toBe('https://ejemplo.test/README.md#t1');
    const mal = at(lineOf('this.Recibir( 12,'));
    expect(mal.map((d) => d.message)).toEqual([
      'Tipo incorrecto: el parámetro tcTexto de TiposArgumento.Recibir se declaró String y recibe Numeric.',
      'Tipo incorrecto: el parámetro tnNumero de TiposArgumento.Recibir se declaró Integer y recibe Character.',
      'Tipo incorrecto: el parámetro tdFecha de TiposArgumento.Recibir se declaró Date y recibe Character.',
      'Tipo incorrecto: el parámetro tlFlag de TiposArgumento.Recibir se declaró Logical y recibe Numeric.',
      'Tipo incorrecto: el parámetro toObj de TiposArgumento.Recibir se declaró Custom y recibe Character.',
    ]);
    // El rango es el del argumento.
    const text = texts.get(rel)!;
    expect(mal[0].range.start).toEqual(posOf(text, '12, "dos"'));
    expect(mal[0].range.end.character - mal[0].range.start.character).toBe(2);
  });

  it('tipos compatibles, .NULL., parámetros sin AS y variables sin tipo no se reportan', () => {
    expect(at(lineOf('this.Recibir( "ok"'))).toEqual([]);
    expect(at(lineOf('this.Recibir( [texto]'))).toEqual([]);
    expect(at(lineOf('Suelta( 5 )'))).toEqual([]);
    expect(at(lineOf('NoExiste('))).toEqual([]);
    // AS con error de tipeo (`Stirng`, `as as String`): tipo desconocido, no se reporta.
    expect(at(lineOf('ConTypo( 1'))).toEqual([]);
  });

  it('variables con AS del método', () => {
    expect(at(lineOf('this.Recibir( lnCant')).map((d) => d.message)).toEqual([
      'Tipo incorrecto: el parámetro tcTexto de TiposArgumento.Recibir se declaró String y recibe Integer.',
      'Tipo incorrecto: el parámetro tnNumero de TiposArgumento.Recibir se declaró Integer y recibe Character.',
      'Tipo incorrecto: el parámetro toObj de TiposArgumento.Recibir se declaró Custom y recibe Integer.',
    ]);
  });

  it('llamadas que siguen con ; y funciones sueltas', () => {
    expect(at(lineOf('\t\t\t.T. )')).map((d) => d.message)).toEqual([
      'Tipo incorrecto: el parámetro tnNumero de TiposArgumento.Recibir se declaró Integer y recibe Logical.',
    ]);
    // Una función suelta no está en una clase: el símbolo va sin prefijo.
    expect(at(lineOf('Suelta( "x" )')).map((d) => d.message)).toEqual([
      'Tipo incorrecto: el parámetro tnValor de Suelta se declaró Number y recibe Character.',
    ]);
  });

  it('typeGroup: familias de tipos', () => {
    expect(typeGroup('Integer')).toBe(typeGroup('Currency'));
    expect(typeGroup('DateTime')).toBe(typeGroup('Date'));
    expect(typeGroup('Memo')).toBe(typeGroup('String'));
    expect(typeGroup('Variant')).toBeUndefined();
    expect(typeGroup(undefined)).toBeUndefined();
    expect(typeGroup('ColaboradorListaDinamica')).toBe('object');
    expect(typeGroup('Stirng', (n) => index.hasClass(n))).toBeUndefined();
    expect(typeGroup('ColaboradorListaDinamica', (n) => index.hasClass(n))).toBe('object');
  });
});

describe('definition / implementation', () => {
  it('F12 sobre la clase en "as X of X.prg" va a la línea 1 del archivo', () => {
    const ctx = ctxAt('base/ComboListaDinamica.prg', 'toColaborador as ColaboradorListaDinamica', 1, 'toColaborador as '.length + 3);
    const locs = definitionWithLocals(resolver.resolveAt(ctx), ctx);
    expect(locs).toHaveLength(1);
    expect(locs[0].uri).toContain('base/ColaboradorListaDinamica.prg');
    expect(locs[0].range.start.line).toBe(0);
  });

  it('F12 sobre "of X.prg" abre el archivo', () => {
    const ctx = ctxAt('base/ComboListaDinamica.prg', 'of ColaboradorListaDinamica.prg', 1, 'of '.length + 2);
    const locs = definitionWithLocals(resolver.resolveAt(ctx), ctx);
    expect(locs[0].uri).toContain('ColaboradorListaDinamica.prg');
  });

  it('F12 sobre this.Metodo y variables locales', () => {
    const ctx = ctxAt('base/ComboListaDinamica.prg', 'this.ObtenerColaborador()', 1, 'this.'.length + 2);
    const t = resolver.resolveAt(ctx)!;
    expect(t.kind).toBe('member');
    expect(t.heuristic).toBeFalsy();
    expect(t.members![0].decl.name).toBe('ObtenerColaborador');
    const v = ctxAt('base/ComboListaDinamica.prg', 'loColaborador = this', 1, 2);
    expect(resolver.resolveAt(v)!.kind).toBe('variable');
  });

  it('miembro de una variable con tipo (local AS)', () => {
    const ctx = ctxAt('base/ComboListaDinamica.prg', 'loColaborador.ObtenerColeccion', 1, 'loColaborador.'.length + 2);
    const t = resolver.resolveAt(ctx)!;
    expect(t.heuristic).toBeFalsy();
    expect(t.members![0].owner!.decl.name).toBe('ColaboradorListaDinamica');
  });

  it('Ctrl+F12 sobre ObtenerConcepto lista los 3 overrides', () => {
    const ctx = ctxAt('base/ColaboradorListaDinamica.prg', 'protected function ObtenerConcepto', 1, 'protected function '.length + 2);
    const locs = implementationLocations(index, resolver.resolveAt(ctx));
    expect(locs).toHaveLength(3);
  });

  it('dodefault salta al método del padre', () => {
    const ctx = ctxAt('productoB/ProductoB_ColaboradorListaDinamica.prg', 'dodefault', 1, 2);
    const t = resolver.resolveAt(ctx)!;
    expect(t.members![0].owner!.decl.name).toBe('ProductoA_ColaboradorListaDinamica');
  });
});

describe('type definition y exclusión heurística', () => {
  const typeDef = (needle: string, delta: number) => {
    const ctx = ctxAt('base/ComboListaDinamica.prg', needle, 1, delta);
    return typeDefinitionLocations(index, resolver.typeAt(ctx), ctx).map((l) => path.basename(l.uri));
  };

  it('variable local AS, this y tipo primitivo/desconocido', () => {
    expect(typeDef('loColaborador.ObtenerColeccion', 2)).toEqual(['ColaboradorListaDinamica.prg']);
    expect(typeDef('this.ObtenerColaborador()', 2)).toEqual(['ComboListaDinamica.prg']);
    expect(typeDef('lcRetorno as String', 2)).toEqual([]);
  });

  it('excludeHeuristic de un plugin filtra la búsqueda por nombre, salvo que no quede nada', () => {
    const ctx = ctxAt('base/ComboListaDinamica.prg', 'loColaborador.ObtenerColeccion', 1, 2);
    const all = resolver.fallbackByName('ObtenerConcepto', ctx);
    expect(all.some((m) => m.decl.uri.includes('/productoA/'))).toBe(true);
    const sinProductoA = new Resolver(index, () => [{ id: 'x', excludeHeuristic: (uri: string) => uri.includes('/productoA/') }], () => ({}) as HostApi);
    const filtered = sinProductoA.fallbackByName('ObtenerConcepto', ctx);
    expect(filtered.length).toBe(all.length - all.filter((m) => m.decl.uri.includes('/productoA/')).length);
    const todo = new Resolver(index, () => [{ id: 'x', excludeHeuristic: () => true }], () => ({}) as HostApi);
    expect(todo.fallbackByName('ObtenerConcepto', ctx)).toHaveLength(all.length);
  });
});

describe('diagnósticos y outline', () => {
  it('D2 con quick fix que quita el ; final', () => {
    const text = texts.get('misc/NoteTrampa.prg')!;
    const uri = pathToUri(path.join(FIXTURES, 'misc/NoteTrampa.prg'));
    const parsed = parsePrg(text, uri);
    const d2 = parsed.diagnostics.find((d) => d.code === 'D2')!;
    const lines = text.split(/\r\n/);
    const fix = removeSemicolonFix(uri, toLspDiagnostic(d2, undefined, coreRuleContext())!, lines[d2.range.start.line])!;
    const edit = fix.edit!.changes![uri][0];
    const line = lines[edit.range.start.line];
    const fixed = line.substring(0, edit.range.start.character) + line.substring(edit.range.end.character);
    expect(fixed.trimEnd().endsWith(';')).toBe(false);
    expect(fixed).toContain('Retorna: Void - nada.');
  });

  it('outline jerárquico', () => {
    const text = texts.get('base/ComboListaDinamica.prg')!;
    const syms = documentSymbols(parsePrg(text, 'file:///x.prg'));
    const combo = syms.find((s) => s.name === 'ComboListaDinamica')!;
    expect(combo.children!.map((c) => c.name)).toContain('ObtenerLista');
  });
});

describe('P1.1: búsqueda por prefijo y listas de tipos', () => {
  it('classesWithPrefix filtra sin distinguir mayúsculas y avisa cuando corta', () => {
    const hits = index.classesWithPrefix('combo', 10);
    expect(hits.items.map((c) => c.decl.name)).toContain('ComboListaDinamica');
    expect(hits.truncated).toBe(false);
    expect(index.classesWithPrefix('COMBO', 10).items.length).toBe(hits.items.length);
    expect(index.classesWithPrefix('nohaynadaasi', 10).items).toEqual([]);
    // Con prefijo vacío entran todas, y el tope corta.
    const todas = index.classesWithPrefix('', 1000);
    expect(todas.items.length).toBeGreaterThan(1);
    expect(todas.truncated).toBe(false);
    const cortada = index.classesWithPrefix('', 1);
    expect(cortada.items.length).toBe(1);
    expect(cortada.truncated).toBe(true);
  });

  it('proceduresWithPrefix encuentra funciones sueltas', () => {
    const hits = index.proceduresWithPrefix('usar', 10);
    expect(hits.items.map((p) => p.decl.name)).toContain('UsarSuelta');
    expect(index.proceduresWithPrefix('usarsueltax', 10).items).toEqual([]);
  });

  it('PRIMITIVE_TYPES y VFP_BASE_CLASS_NAMES no se desincronizan de sus conjuntos', () => {
    expect(PRIMITIVE_TYPES.length).toBeGreaterThan(20);
    for (const t of PRIMITIVE_TYPES) expect(isPrimitiveType(t), t).toBe(true);
    expect(VFP_BASE_CLASS_NAMES.length).toBe(VFP_BASE_CLASSES.size);
    for (const n of VFP_BASE_CLASS_NAMES) expect(VFP_BASE_CLASSES.has(n.toLowerCase()), n).toBe(true);
    // El casing es el que se escribe: nunca todo en minúsculas.
    expect(VFP_BASE_CLASS_NAMES).toContain('Custom');
    expect(PRIMITIVE_TYPES).toContain('String');
  });
});

describe('P1.2: document links (E2.2)', () => {
  const rel = 'misc/Enlaces.prg';
  const lineas = (): string[] => texts.get(rel)!.split(/\r\n|\n|\r/);

  interface Link {
    text: string;
    line: number;
    target: string;
    tooltip: string;
  }

  function links(): Link[] {
    const ls = lineas();
    const ctx = ctxAt(rel, '#INCLUDE');
    return documentLinks(ctx, index).map((l) => ({
      text: ls[l.range.start.line].substring(l.range.start.character, l.range.end.character),
      line: l.range.start.line,
      target: (l.target ?? '').toLowerCase(),
      tooltip: l.tooltip ?? '',
    }));
  }

  /** Links de la línea física que contiene `needle`. */
  function enLinea(all: Link[], needle: string): Link[] {
    const n = lineas().findIndex((t) => t.includes(needle));
    expect(n, needle).toBeGreaterThanOrEqual(0);
    return all.filter((l) => l.line === n);
  }

  it('#include resuelve primero al lado del archivo', () => {
    const [l] = enLinea(links(), '#INCLUDE build.h');
    expect(l.text).toBe('build.h');
    // Hay otro build.h en `base`, con capa más prioritaria: gana el de al lado igual.
    expect(l.target.endsWith('misc/build.h')).toBe(true);
  });

  it('#include entre comillas resuelve por el índice, por precedencia de capa', () => {
    const [l] = enLinea(links(), '#INCLUDE "erroresFTP.h"');
    // El link va sobre el nombre, sin las comillas.
    expect(l.text).toBe('erroresFTP.h');
    expect(l.target.endsWith('productoa/erroresftp.h')).toBe(true);
    expect(l.tooltip).toContain('2 archivos');
  });

  it('no se linkea lo que no existe', () => {
    const all = links();
    expect(enLinea(all, '#include NoExiste.h')).toEqual([]);
    expect(enLinea(all, 'do NoExisteNada')).toEqual([]);
  });

  it('SET PROCEDURE TO a, b ADDITIVE da un link por archivo y ninguno por ADDITIVE', () => {
    const ls = enLinea(links(), 'SET PROCEDURE TO ComboListaDinamica, Firmas ADDITIVE');
    expect(ls.map((l) => l.text)).toEqual(['ComboListaDinamica', 'Firmas']);
    expect(ls[0].target.endsWith('base/combolistadinamica.prg')).toBe(true);
    expect(ls[1].target.endsWith('misc/firmas.prg')).toBe(true);
  });

  it('SET CLASSLIB TO con ADDITIVE abreviado no linkea el ADD', () => {
    const ls = enLinea(links(), 'set classlib to ComboListaDinamica add');
    expect(ls.map((l) => l.text)).toEqual(['ComboListaDinamica']);
  });

  it('SET PROCEDURE TO (expresión) no se linkea', () => {
    expect(enLinea(links(), 'SET PROCEDURE TO (tcRuta)')).toEqual([]);
  });

  it('OF lib.prg linkea en define class y en un local', () => {
    const all = links();
    const clase = enLinea(all, 'define class Enlaces');
    const local = enLinea(all, 'local loCombo as');
    expect(clase.map((l) => l.text)).toEqual(['ComboListaDinamica.prg']);
    expect(local.map((l) => l.text)).toEqual(['ComboListaDinamica.prg']);
    expect(local[0].target.endsWith('base/combolistadinamica.prg')).toBe(true);
  });

  it('DO archivo sí, DO CASE y DO WHILE no', () => {
    const all = links();
    expect(enLinea(all, 'do Firmas').map((l) => l.text)).toEqual(['Firmas']);
    expect(enLinea(all, 'do case')).toEqual([]);
    expect(enLinea(all, 'do while')).toEqual([]);
  });

  it('NewObject linkea la librería del segundo argumento', () => {
    const ls = enLinea(links(), 'NewObject(');
    expect(ls.map((l) => l.text)).toEqual(['ComboListaDinamica.prg']);
  });

  it('comentarios y strings no se linkean', () => {
    const all = links();
    expect(enLinea(all, '&& SET PROCEDURE TO Firmas')).toEqual([]);
    expect(enLinea(all, '"lista of Firmas.prg"')).toEqual([]);
  });
});

describe('P1.2: escaneo de archivos auxiliares', () => {
  it('registra los .h por nombre, sin parsearlos ni contarlos', async () => {
    const idx = new SymbolIndex();
    const total = await scanRoots([{ path: FIXTURES, layer: WS }], idx, {
      exclude: [],
      headersOnly: [],
      maxFileSizeKB: 512,
      callNames: ['createobject', 'newobject'],
      fallbackComments: true,
      auxExtensions: ['h'],
    });
    const prgs = fg.sync('**/*.prg', { cwd: FIXTURES, caseSensitiveMatch: false });
    // El total son los .prg: los auxiliares no se parsean.
    expect(total).toBe(prgs.length);
    expect([...idx.allFiles()].length).toBe(prgs.length);
    expect(idx.auxFilesNamed('build.h').length).toBe(2);
    expect(idx.auxFilesNamed('BUILD.H').length).toBe(2);
    expect(idx.auxFilesNamed('noexiste.h')).toEqual([]);
    idx.clear();
    expect(idx.auxFilesNamed('build.h')).toEqual([]);
  });
});

describe('P3.6 (T2): tipo de lo asignado frente al AS de la variable', () => {
  const rel = 'misc/TiposAsignacion.prg';
  const diags = () => {
    const text = texts.get(rel)!;
    const uri = pathToUri(path.join(FIXTURES, rel));
    return argumentDiagnostics(uri, text, parsePrg(text, uri), index, resolver, MISC, { types: false, dodefaultArguments: false, assignments: true });
  };
  const lineOf = (needle: string) => posOf(texts.get(rel)!, needle).line;
  const at = (needle: string) => diags().filter((d) => d.range.start.line === lineOf(needle));

  it('avisa, como información, cuando el tipo no es el declarado', () => {
    const all = diags();
    expect(all.every((d) => d.code === ASSIGN_TYPE_MISMATCH)).toBe(true);
    const ctx = coreRuleContext();
    expect(toLspDiagnostic(all[0], undefined, ctx)!.severity).toBe(DiagnosticSeverity.Information);
    expect(toLspDiagnostic(all[0], undefined, ctx)!.codeDescription!.href).toBe('https://ejemplo.test/README.md#t2');
  });

  it('un literal de otra familia', () => {
    expect(at('lcTexto = 5').map((d) => d.message)).toEqual([
      'Tipo incorrecto en la asignación: lcTexto es Character y recibe Numeric (TiposAsignacion.Hacer).',
    ]);
    expect(at('lnTotal = "cinco"').map((d) => d.message)).toEqual([
      'Tipo incorrecto en la asignación: lnTotal es Numeric y recibe Character (TiposAsignacion.Hacer).',
    ]);
    // El rango es lo asignado, no la variable.
    const d = at('lcTexto = 5')[0];
    expect(texts.get(rel)!.split('\r\n')[d.range.start.line].substring(d.range.start.character, d.range.end.character)).toBe('5');
  });

  it('el retorno de un método tipado, resuelto sin heurística', () => {
    expect(at('lnTotal = this.Nombre()').map((d) => d.message)).toEqual([
      'Tipo incorrecto en la asignación: lnTotal es Numeric y recibe Character (TiposAsignacion.Hacer).',
    ]);
    // Receptor sin tipo: la llamada se resolvería por nombre, y eso no alcanza para afirmar nada.
    expect(at('lcTexto = loOtro.Contar()')).toEqual([]);
    // Y una función que no está en el índice tampoco.
    expect(at('lcTexto = NoExiste()')).toEqual([]);
  });

  it('otra variable con AS, también con `m.`', () => {
    expect(at('lcTexto = lnTotal').map((d) => d.message)).toEqual([
      'Tipo incorrecto en la asignación: lcTexto es Character y recibe Numeric (TiposAsignacion.Hacer).',
    ]);
    expect(at('m.lcTexto = .T.').map((d) => d.message)).toEqual([
      'Tipo incorrecto en la asignación: lcTexto es Character y recibe Logical (TiposAsignacion.Hacer).',
    ]);
  });

  it('lo compatible no avisa', () => {
    for (const linea of [
      'lcTexto = this.Nombre()', // el tipo que corresponde
      'lnTotal = this.Contar()',
      'lnTotal = 1.5', // los numéricos entre sí
      'ldFecha = {^2026-01-01 10:30}', // Date con DateTime
      'loObj = .NULL.', // .NULL. vale para cualquier tipo
      'luLibre = 1', // sin AS, no se sabe
      'lnTotal = lnTotal + 1', // una expresión no se analiza
      'this.oProp = 5', // una propiedad no declara tipo
      'loObj = this',
    ]) {
      expect(at(linea), linea).toEqual([]);
    }
  });

  it('una macro deja la línea sin analizar', () => {
    const text = texts.get(rel)!.replace('lcTexto = 5', 'lcTexto = &lcMacro');
    const uri = pathToUri(path.join(FIXTURES, rel));
    const d = argumentDiagnostics(uri, text, parsePrg(text, uri), index, resolver, MISC, { types: false, dodefaultArguments: false, assignments: true });
    expect(d.filter((x) => x.range.start.line === posOf(text, 'lcTexto = &lcMacro').line)).toEqual([]);
  });

  it('se apaga con su regla, sin tocar T1 ni A1', () => {
    const text = texts.get(rel)!;
    const uri = pathToUri(path.join(FIXTURES, rel));
    expect(argumentDiagnostics(uri, text, parsePrg(text, uri), index, resolver, MISC, { types: true, dodefaultArguments: true, assignments: false })).toEqual([]);
    expect(diags().length).toBeGreaterThan(0);
  });
});
