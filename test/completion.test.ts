import { beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { CompletionItem } from 'vscode-languageserver-types';
import { SymbolIndex, LayerInfo } from '../src/core/index/symbolIndex';
import { parsePrg } from '../src/core/parser/prgParser';
import { readPrgSync } from '../src/core/text/encoding';
import { pathToUri } from '../src/core/uri';
import { buildCursorContext, Resolver } from '../src/core/features/resolve';
import {
  completion,
  dodefaultArgsCompletion,
  identifierCompletion,
  memberCompletion,
  resolveCompletionItem,
  templateCompletion,
  type CompletionSettings,
} from '../src/core/features/completion';
import type { HostApi, VfpPlugin } from '../src/core/plugin';
import { FIXTURES, posOf } from './helpers';

const WS: LayerInfo = { id: 'ws', label: 'base', priority: 0, role: 'source' };
const MISC: LayerInfo = { id: 'misc', label: 'misc', priority: 1, role: 'source' };
const DOWN = (n: string, i: number): LayerInfo => ({ id: n, label: `${n} (consumidor)`, priority: 1000 + i, role: 'downstream' });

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

const SIN_CATEGORIAS: CompletionSettings = { noteCategories: [] };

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
  load('misc', MISC);
  load('herencia', WS);
  load('productoA', DOWN('productoA', 0));
  load('productoB', DOWN('productoB', 1));
  load('productoC', DOWN('productoC', 2));
});

function ctxAt(rel: string, needle: string, delta = 0, override?: string) {
  const text = override ?? texts.get(rel)!;
  const uri = pathToUri(path.join(FIXTURES, rel));
  return buildCursorContext(uri, text, parsePrg(text, uri), posOf(text, needle, 1, delta), index, WS);
}

/** Reemplaza un tramo del fixture por `src`, donde `|` marca el cursor. */
function escribir(rel: string, buscado: string, src: string) {
  const original = texts.get(rel)!;
  const conMarca = original.replace(buscado, src);
  if (conMarca === original) throw new Error(`No se encontró "${buscado}"`);
  const text = conMarca.replace('|', '');
  const uri = pathToUri(path.join(FIXTURES, rel));
  const ctx = buildCursorContext(uri, text, parsePrg(text, uri), posOf(conMarca, '|'), index, WS);
  return { ctx, list: identifierCompletion(ctx, api) };
}

const labels = (items: CompletionItem[] | undefined): string[] => (items ?? []).map((i) => i.label);
const nuevoTexto = (items: CompletionItem[], label: string): string | undefined => {
  const it = items.find((i) => i.label === label);
  expect(it, label).toBeDefined();
  return (it!.textEdit as { newText: string }).newText;
};

const COMBO = 'base/ComboListaDinamica.prg';
const COLAB = 'base/ColaboradorListaDinamica.prg';

describe('completion de miembros (después de un punto)', () => {
  it('ofrece los miembros del tipo del receptor, con paréntesis solo si no los hay', () => {
    const rel = COMBO;
    const texto = texts.get(rel)!.replace('loColaborador.ObtenerColeccion( tcEntidad', 'loColaborador.Obt( tcEntidad');
    const items = memberCompletion(ctxAt(rel, 'loColaborador.Obt(', 'loColaborador.'.length + 3, texto), api)!;
    expect(labels(items)).toContain('ObtenerColeccion');
    expect(labels(items)).toContain('ExisteDefinicion');
    // Hay '(' a la derecha: no se duplican paréntesis.
    expect(items.find((i) => i.label === 'ObtenerColeccion')!.insertText).toBeUndefined();

    const sinParen = texts.get(rel)!.replace('loColaborador.ObtenerColeccion( tcEntidad, tcAtributo, this.lEstoyEnUnListado )', 'loColaborador.');
    const item = memberCompletion(ctxAt(rel, 'loColaborador.\r', 'loColaborador.'.length, sinParen), api)!.find((i) => i.label === 'ObtenerColeccion')!;
    expect(item.insertText).toBe('ObtenerColeccion($0)');
    expect(item.command?.command).toBe('editor.action.triggerParameterHints');
  });

  it('los protegidos solo dentro de la jerarquía', () => {
    // `ObtenerConcepto` es protected de ColaboradorListaDinamica: desde ComboListaDinamica no se ofrece.
    const rel = COMBO;
    const texto = texts.get(rel)!.replace('loColaborador.ObtenerColeccion( tcEntidad', 'loColaborador.Obtener( tcEntidad');
    const desdeAfuera = memberCompletion(ctxAt(rel, 'loColaborador.Obtener(', 'loColaborador.'.length + 7, texto), api)!;
    expect(labels(desdeAfuera)).toContain('ObtenerColeccion');
    expect(labels(desdeAfuera)).not.toContain('ObtenerConcepto');

    // En una subclase, `this.` sí los ve.
    const sub = 'productoA/ProductoA_ColaboradorListaDinamica.prg';
    const conThis = texts.get(sub)!.replace('local lcRetorno as String', 'this.Obtener');
    const items = memberCompletion(ctxAt(sub, 'this.Obtener', 'this.Obtener'.length, conThis), api)!;
    expect(labels(items)).toContain('ObtenerConcepto');
  });

  it('nada si el receptor no tiene tipo, y `m.` no es un receptor', () => {
    const rel = COMBO;
    const sinTipo = texts.get(rel)!.replace('lcRetorno = ""', 'loQueSea.');
    expect(memberCompletion(ctxAt(rel, 'loQueSea.', 'loQueSea.'.length, sinTipo), api)).toBeUndefined();
    const memoria = texts.get(rel)!.replace('lcRetorno = ""', 'm.');
    expect(memberCompletion(ctxAt(rel, 'm.', 'm.'.length, memoria), api)).toBeUndefined();
  });
});

describe('completion de identificador', () => {
  it('en un método, "lo" ofrece sus locales y parámetros, no los de otro método', () => {
    const r = escribir(COMBO, 'loColaborador = this.ObtenerColaborador()', 'lo|');
    expect(labels(r.list?.items)).toContain('loColaborador');
    expect(labels(r.list?.items)).toContain('loColeccion');
    // loItem es local de ObtenerDatos, otro método.
    expect(labels(r.list?.items)).not.toContain('lnArea');
    expect(r.list!.items.find((i) => i.label === 'loColaborador')!.detail).toContain('ColaboradorListaDinamica');
  });

  it('los miembros propios y heredados insertan el receptor; una propiedad no lleva paréntesis', () => {
    const r = escribir(COMBO, 'loColaborador = this.ObtenerColaborador()', 'Obtener|');
    expect(labels(r.list?.items)).toEqual(expect.arrayContaining(['ObtenerLista', 'ObtenerColaborador']));
    expect(nuevoTexto(r.list!.items, 'ObtenerLista')).toBe('this.ObtenerLista($0)');
    const prop = escribir(COMBO, 'loColaborador = this.ObtenerColaborador()', 'oCola|');
    expect(nuevoTexto(prop.list!.items, 'oColaborador')).toBe('this.oColaborador');
  });

  it('dentro de un `with this` el receptor es `.`', () => {
    const conWith = texts.get(COMBO)!.replace(
      'loColaborador = this.ObtenerColaborador()',
      'with this\r\n\t\t\tObtener|\r\n\t\tendwith',
    );
    const text = conWith.replace('|', '');
    const uri = pathToUri(path.join(FIXTURES, COMBO));
    const ctx = buildCursorContext(uri, text, parsePrg(text, uri), posOf(conWith, '|'), index, WS);
    const items = identifierCompletion(ctx, api)!.items;
    expect(nuevoTexto(items, 'ObtenerLista')).toBe('.ObtenerLista($0)');
  });

  it('`define class … as` ofrece clases y bases de VFP, sin primitivos, y completa el OF', () => {
    const r = escribir(COMBO, 'define class ComboListaDinamica as ComboServicio of ComboServicio.prg', 'define class X as Cola|');
    expect(labels(r.list?.items)).toContain('ColaboradorListaDinamica');
    // "Memo" es un primitivo: en herencia no corresponde.
    expect(labels(r.list?.items)).not.toContain('Memo');
    expect(nuevoTexto(r.list!.items, 'ColaboradorListaDinamica')).toBe('ColaboradorListaDinamica of ColaboradorListaDinamica.prg');
    const base = escribir(COMBO, 'define class ComboListaDinamica as ComboServicio of ComboServicio.prg', 'define class X as Cu|');
    expect(labels(base.list?.items)).toEqual(expect.arrayContaining(['Custom', 'Cursor', 'CursorAdapter']));
  });

  it('`local x as` ofrece primitivos y clases, y no repite el OF si ya está', () => {
    const r = escribir(COMBO, 'local lcVacio as String, lcTipoDato as String', 'local lcX as Me|');
    expect(labels(r.list?.items)).toContain('Memo');
    const conOf = escribir(COMBO, 'define class ComboListaDinamica as ComboServicio of ComboServicio.prg', 'define class X as Cola| of otro.prg');
    expect(nuevoTexto(conOf.list!.items, 'ColaboradorListaDinamica')).toBe('ColaboradorListaDinamica');
  });

  it('procedimientos del índice y funciones nativas de VFP', () => {
    const r = escribir(COMBO, 'lcRetorno = ""', 'ALLTR|');
    expect(labels(r.list?.items)).toContain('ALLTRIM');
    expect(nuevoTexto(r.list!.items, 'ALLTRIM')).toBe('ALLTRIM($0)');
    expect(r.list!.items.find((i) => i.label === 'ALLTRIM')!.detail).toContain('cTexto');
    const proc = escribir('misc/Firmas.prg', 'lcX = Foo( "x,y",  )', 'Fo|');
    expect(labels(proc.list?.items)).toContain('Foo');
  });

  it('no aparece en comentarios, strings, TEXT…ENDTEXT ni después de un punto; `m.` solo locales', () => {
    expect(escribir(COMBO, 'lcRetorno = ""', '* lo|').list).toBeUndefined();
    expect(escribir(COMBO, 'lcRetorno = ""', 'lcX = "lo|"').list).toBeUndefined();
    expect(escribir(COMBO, 'lcRetorno = ""', 'this.lo|').list).toBeUndefined();
    expect(escribir(COMBO, 'lcRetorno = ""', 'text to lcX\r\nlo|\r\nendtext').list).toBeUndefined();
    const m = escribir(COMBO, 'loColaborador = this.ObtenerColaborador()', 'm.lo|');
    expect(labels(m.list?.items).every((l) => l.startsWith('lo'))).toBe(true);
    expect(labels(m.list?.items)).not.toContain('ObtenerLista');
  });

  it('`_screen` se ofrece siempre; un plugin suma las globales que el núcleo no conoce', () => {
    expect(labels(escribir(COMBO, 'lcRetorno = ""', '_scr|').list?.items)).toContain('_screen');
    plugins = [
      {
        id: 'prueba',
        completionItems: (word) =>
          word.as ? undefined : [{ label: 'goGlobal', detail: 'global del framework', sortText: '3goglobal' }],
      },
    ];
    try {
      const r = escribir(COMBO, 'lcRetorno = ""', 'goG|');
      const item = r.list!.items.find((i) => i.label === 'goGlobal')!;
      expect(item.detail).toBe('global del framework');
      // El núcleo le pone el rango a reemplazar, igual que a los suyos.
      expect((item.textEdit as { newText: string }).newText).toBe('goGlobal');
    } finally {
      plugins = [];
    }
  });

  it('`completionItem/resolve` trae la doc recién al mirar el ítem', () => {
    const r = escribir(COMBO, 'lcRetorno = ""', 'Obtener|');
    const item = r.list!.items.find((i) => i.label === 'ObtenerLista')!;
    expect(item.documentation).toBeUndefined();
    const doc = resolveCompletionItem(item, api).documentation as { value: string };
    expect(doc.value).toContain('RowSource');
  });
});

describe('plantillas al escribir', () => {
  const plantillas = (rel: string, buscado: string, src: string, s = SIN_CATEGORIAS) => {
    const original = texts.get(rel)!;
    const conMarca = original.replace(buscado, src);
    const text = conMarca.replace('|', '');
    const uri = pathToUri(path.join(FIXTURES, rel));
    const ctx = buildCursorContext(uri, text, parsePrg(text, uri), posOf(conMarca, '|'), index, WS);
    return templateCompletion(ctx, s, api);
  };

  it('dentro de una clase ofrece los métodos, con la indentación de la clase', () => {
    const items = plantillas(COMBO, 'function CompletarCombo() as Void', 'fun|')!;
    expect(labels(items)).toEqual(expect.arrayContaining(['function – método', 'protected function – método', 'funcnote – método']));
    const newText = (items.find((i) => i.label === 'function – método')!.textEdit as { newText: string }).newText;
    expect(newText).toMatch(/^\tfunction \$\{1:Nombre\}/);
  });

  it('fuera de una clase ofrece `define class`, `function` y `funcnote`', () => {
    const items = plantillas('misc/Firmas.prg', 'function Bar( a, b )', 'def|')!;
    expect(labels(items)).toEqual(['define class']);
    expect((items[0].textEdit as { newText: string }).newText).toMatch(/^define class/);
  });

  it('el separador y la sangría los pone el plugin', () => {
    plugins = [{ id: 'prueba', templateStyle: () => ({ separator: '*===', indent: '  ' }) }];
    try {
      const items = plantillas(COMBO, 'function CompletarCombo() as Void', 'fun|')!;
      const newText = (items.find((i) => i.label === 'function – método')!.textEdit as { newText: string }).newText;
      expect(newText.split('\n')[0]).toBe('  *===');
      expect(newText.split('\n')[1]).toMatch(/^ {2}function/);
    } finally {
      plugins = [];
    }
  });

  it('las categorías del `funcnote` salen de la configuración; sin categorías, texto libre', () => {
    const libre = plantillas(COMBO, 'function CompletarCombo() as Void', 'funcnote|')!;
    expect((libre[0].textEdit as { newText: string }).newText).toContain('[${1:Categoria}]');
    const conLista = plantillas(COMBO, 'function CompletarCombo() as Void', 'funcnote|', { noteCategories: ['Contrato', 'Gotcha'] })!;
    expect((conLista[0].textEdit as { newText: string }).newText).toContain('[${1|Contrato,Gotcha|}]');
  });

  it('nada dentro de un `#if .f.`', () => {
    expect(plantillas(COMBO, '\t\tlocal this as ComboListaDinamica of ComboListaDinamica.prg', '\t\tfun|')).toBeUndefined();
  });
});

describe('P2.1: overrides al escribir function', () => {
  const HIJA = 'herencia/Hija.prg';
  /** Escribe `src` (con `|` en el cursor) en lugar de `buscado` y devuelve los ítems. */
  const overrides = (rel: string, buscado: string, src: string) => {
    const original = texts.get(rel)!;
    const conMarca = original.replace(buscado, src);
    if (conMarca === original) throw new Error('No se encontró ' + buscado);
    const text = conMarca.replace('|', '');
    const uri = pathToUri(path.join(FIXTURES, rel));
    const ctx = buildCursorContext(uri, text, parsePrg(text, uri), posOf(conMarca, '|'), index, WS);
    return templateCompletion(ctx, SIN_CATEGORIAS, api) ?? [];
  };
  const soloOverrides = (items: CompletionItem[]) => items.filter((i) => i.sortText!.startsWith('1_'));

  it('ofrece los métodos de los ancestros: el padre directo primero y alfabético dentro de cada nivel', () => {
    const items = overrides(HIJA, '&& AQUI', 'fun|');
    expect(labels(soloOverrides(items))).toEqual([
      'Guardar( toItem, tlForzar ) as Integer',
      'Validar() as Boolean',
      'Armar( tcModo, tnVeces ) as Boolean',
      'Avisar( tcTexto )',
      'Preparar( tcModo ) as String',
      'Refrescar() as Void',
    ]);
    expect(soloOverrides(items).map((i) => i.sortText)).toEqual([
      '1_01_guardar',
      '1_01_validar',
      '1_02_armar',
      '1_02_avisar',
      '1_02_preparar',
      '1_02_refrescar',
    ]);
    // Las plantillas del núcleo van antes, en su banda 0_.
    const plantillas = items.filter((i) => i.sortText!.startsWith('0_'));
    expect(plantillas.length).toBeGreaterThan(0);
    expect(items.findIndex((i) => i.sortText!.startsWith('1_'))).toBe(plantillas.length);
  });

  it('no ofrece los hidden del ancestro, los accesores ni los que la clase ya define', () => {
    const nombres = labels(soloOverrides(overrides(HIJA, '&& AQUI', 'fun|')));
    expect(nombres.some((l) => l.startsWith('Secreta'))).toBe(false);
    expect(nombres.some((l) => l.startsWith('oCache_Access'))).toBe(false);
    expect(nombres.some((l) => l.startsWith('Cerrar'))).toBe(false);
  });

  it('un método que está en varios ancestros se ofrece una vez, el del más cercano', () => {
    const validar = soloOverrides(overrides(HIJA, '&& AQUI', 'fun|')).filter((i) => i.label.startsWith('Validar'));
    expect(validar).toHaveLength(1);
    expect(validar[0].detail).toBe('override de Madre');
  });

  it('inserta la firma del padre con el dodefault() de sus parámetros como placeholder', () => {
    const items = overrides(HIJA, '&& AQUI', 'fun|');
    expect(nuevoTexto(items, 'Armar( tcModo, tnVeces ) as Boolean')).toBe(
      '\tfunction Armar( tcModo as String, tnVeces as Integer ) as Boolean\n' +
        '\t\tlocal llRetorno\n' +
        '\t\tllRetorno = ${1:dodefault( tcModo, tnVeces )}\n' +
        '\t\t$0\n' +
        '\t\treturn llRetorno\n' +
        '\tendfunc',
    );
    // El modificador del padre se conserva.
    expect(nuevoTexto(items, 'Preparar( tcModo ) as String')).toMatch(/^\tprotected function Preparar\( tcModo as String \) as String\n/);
  });

  it('sin retorno (o as Void) no pone la local, y un procedure cierra con endproc', () => {
    const items = overrides(HIJA, '&& AQUI', 'fun|');
    expect(nuevoTexto(items, 'Refrescar() as Void')).toBe('\tfunction Refrescar() as Void\n\t\t${1:dodefault()}\n\t\t$0\n\tendfunc');
    expect(nuevoTexto(items, 'Avisar( tcTexto )')).toBe('\tprocedure Avisar( tcTexto as String )\n\t\t${1:dodefault( tcTexto )}\n\t\t$0\n\tendproc');
  });

  it('la doc es el NOTE del padre y llega recién en el resolve', () => {
    const item = overrides(HIJA, '&& AQUI', 'fun|').find((i) => i.label.startsWith('Armar'))!;
    expect(item.documentation).toBeUndefined();
    const doc = resolveCompletionItem(item, api).documentation as { value: string };
    expect(doc.value).toContain('Arma el contenido');
    expect(doc.value).toContain('Abuela');
  });

  it('el detalle dice de qué ancestro viene y, si es de otra capa, cuál', () => {
    const sub = 'productoA/ProductoA_ColaboradorListaDinamica.prg';
    const items = soloOverrides(overrides(sub, 'local lcRetorno as String', 'fun|'));
    expect(labels(items)).toEqual([
      'ExisteDefinicion( tcEntidad, tcAtributo ) as Boolean',
      'ObtenerClave( tcEntidad, tcAtributo ) as String',
      'ObtenerColeccion( tcEntidad, tcAtributo, tlListado ) as appcoleccion',
    ]);
    expect(items[0].detail).toBe('override de ColaboradorListaDinamica · base');
  });

  it('fuera de una clase y dentro de un `#if .f.` no se ofrece ninguno', () => {
    expect(soloOverrides(overrides('misc/Firmas.prg', 'function Bar( a, b )', 'fun|'))).toEqual([]);
    expect(overrides(HIJA, '\t\tlocal this as Hija of Hija.prg', '\t\tfun|')).toEqual([]);
  });

  it('el separador y la sangría los pone el plugin, igual que en las plantillas', () => {
    plugins = [{ id: 'prueba', templateStyle: () => ({ separator: '*===', indent: '  ' }) }];
    try {
      const items = overrides(HIJA, '&& AQUI', 'fun|');
      expect(nuevoTexto(items, 'Refrescar() as Void')).toBe('  *===\n  function Refrescar() as Void\n  \t${1:dodefault()}\n  \t$0\n  endfunc');
    } finally {
      plugins = [];
    }
  });
});

describe('P2.2: argumentos de dodefault(', () => {
  const HIJA = 'herencia/Hija.prg';
  /** Escribe un método entero dentro de la clase Hija, con `|` en el cursor. */
  const enHija = (metodo: string) => {
    const conMarca = texts.get(HIJA)!.replace('\t&& AQUI', metodo);
    const text = conMarca.replace('|', '');
    const uri = pathToUri(path.join(FIXTURES, HIJA));
    return buildCursorContext(uri, text, parsePrg(text, uri), posOf(conMarca, '|'), index, WS);
  };
  const arg = (metodo: string) => dodefaultArgsCompletion(enHija(metodo), api);
  const ARMAR = '\tfunction Armar( tcA as String, tnB as Integer ) as Boolean\n\t\treturn dodefault( |)\n\tendfunc';

  it('ofrece los parámetros de la hija recortados a los que recibe el padre', () => {
    // Abuela.Armar( tcModo, tnVeces ) recibe dos.
    expect(arg(ARMAR)?.label).toBe('tcA, tnB');
    expect(arg('\tfunction Armar( tcA as String ) as Boolean\n\t\treturn dodefault( |)\n\tendfunc')?.label).toBe('tcA');
    // Abuela.Preparar( tcModo ) recibe uno: los de más no se pasan, que en runtime es un error.
    expect(arg('\tprotected function Preparar( tcA as String, tnB as Integer, tlC as Boolean ) as String\n\t\treturn dodefault( |)\n\tendfunc')?.label).toBe('tcA');
  });

  it('va primero en la lista y preseleccionado, con el método del padre en el detalle', () => {
    const lista = completion(enHija(ARMAR), SIN_CATEGORIAS, api);
    expect(lista.items[0].label).toBe('tcA, tnB');
    expect(lista.items[0].preselect).toBe(true);
    expect(lista.items[0].detail).toBe('argumentos para Abuela.Armar');
    expect((lista.items[0].textEdit as { newText: string }).newText).toBe('tcA, tnB');
    // El resto de la completion sigue estando.
    expect(labels(lista.items)).toContain('tcA');
  });

  it('no se ofrece si la hija no recibe parámetros, si el padre no recibe ninguno o si el padre no lo define', () => {
    expect(arg('\tfunction Armar() as Boolean\n\t\treturn dodefault( |)\n\tendfunc')).toBeUndefined();
    // Abuela.Refrescar() no recibe nada.
    expect(arg('\tfunction Refrescar( tcA as String ) as Void\n\t\tdodefault( |)\n\tendfunc')).toBeUndefined();
    expect(arg('\tfunction Inventado( tcA as String ) as Void\n\t\tdodefault( |)\n\tendfunc')).toBeUndefined();
  });

  it('solo en el primer argumento, y nunca en un procedimiento suelto', () => {
    expect(arg('\tfunction Armar( tcA as String, tnB as Integer ) as Boolean\n\t\treturn dodefault( tcA, |)\n\tendfunc')).toBeUndefined();
    const rel = 'misc/Firmas.prg';
    const conMarca = texts.get(rel)!.replace('return tcA + tcB + tcC', 'return dodefault( |)');
    const text = conMarca.replace('|', '');
    const uri = pathToUri(path.join(FIXTURES, rel));
    const ctx = buildCursorContext(uri, text, parsePrg(text, uri), posOf(conMarca, '|'), index, WS);
    expect(dodefaultArgsCompletion(ctx, api)).toBeUndefined();
  });
});

describe('entrada única', () => {
  it('suma las plantillas a los identificadores y queda incompleta', () => {
    const original = texts.get(COMBO)!;
    const conMarca = original.replace('function CompletarCombo() as Void', 'fun|');
    const text = conMarca.replace('|', '');
    const uri = pathToUri(path.join(FIXTURES, COMBO));
    const ctx = buildCursorContext(uri, text, parsePrg(text, uri), posOf(conMarca, '|'), index, WS);
    const list = completion(ctx, SIN_CATEGORIAS, api);
    expect(labels(list.items)).toContain('function – método');
    expect(list.isIncomplete).toBe(true);
  });

  it('dentro de un literal manda el plugin, y sin plugin no se ofrece nada', () => {
    const ctx = ctxAt(COLAB, '"ADT_", ""', 2);
    expect(completion(ctx, SIN_CATEGORIAS, api).items).toEqual([]);
    plugins = [
      {
        id: 'prueba',
        stringCompletion: (call) =>
          call.callee.toLowerCase() === 'strtran' ? { isIncomplete: false, items: [{ label: `arg${call.argIndex}` }] } : undefined,
      },
    ];
    try {
      expect(labels(completion(ctx, SIN_CATEGORIAS, api).items)).toEqual(['arg1']);
    } finally {
      plugins = [];
    }
  });
});
