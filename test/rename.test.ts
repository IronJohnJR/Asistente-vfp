import { describe, expect, it } from 'vitest';
import { AnnotatedTextEdit, TextDocumentEdit, TextEdit } from 'vscode-languageserver-types';
import { SymbolIndex, LayerInfo } from '../src/core/index/symbolIndex';
import { buildCursorContext, Resolver } from '../src/core/features/resolve';
import { prepareRename, renameEdits, RenameError, SOLO_VARIABLES, CON_MACROS, ANOTACION_STRING } from '../src/core/features/rename';
import type { HostApi, VfpPlugin } from '../src/core/plugin';
import { loadFixture, parseFixture, posOf } from './helpers';

const WS: LayerInfo = { id: 'ws', label: 'base', priority: 0, role: 'source' };
const FIXTURE = 'rename/Taller.prg';

const index = new SymbolIndex();
const { text, uri, parsed } = parseFixture(FIXTURE);
index.upsert({ uri, parsed, layer: WS });
const plugins: VfpPlugin[] = [];
const resolver = new Resolver(index, () => plugins, () => api);
const api = { index, resolver, plugins: () => plugins } as unknown as HostApi;

const lines = loadFixture(FIXTURE).text.split(/\r\n|\n/);

/** Contexto con el cursor sobre la aparición `n` de la palabra. */
function ctxEn(needle: string, occurrence = 1, delta = 1) {
  const position = posOf(text, needle, occurrence, delta);
  return buildCursorContext(uri, text, parsed, position, index, WS);
}

const editsDe = (edit: { documentChanges?: unknown[] }): (TextEdit | AnnotatedTextEdit)[] =>
  ((edit.documentChanges?.[0] as TextDocumentEdit).edits ?? []) as (TextEdit | AnnotatedTextEdit)[];

/** Texto resultante de aplicar las ediciones (de atrás para adelante, para no correr los rangos). */
function aplicar(edits: (TextEdit | AnnotatedTextEdit)[]): string[] {
  const out = [...lines];
  for (const e of [...edits].sort((a, b) => b.range.start.line - a.range.start.line || b.range.start.character - a.range.start.character)) {
    const l = out[e.range.start.line];
    out[e.range.start.line] = l.slice(0, e.range.start.character) + e.newText + l.slice(e.range.end.character);
  }
  return out;
}

const lineaDe = (needle: string): number => lines.findIndex((l) => l.includes(needle));

describe('rename nivel 1 (P1.7)', () => {
  it('renombra un parámetro en la firma, el cuerpo y los m.', () => {
    const ctx = ctxEn('tcEstado as String');
    expect(prepareRename(ctx, api)).toEqual({
      range: { start: posOf(text, 'tcEstado as String'), end: { line: lineaDe('procedure Revisar'), character: posOf(text, 'tcEstado as String').character + 8 } },
      placeholder: 'tcEstado',
    });
    const edits = editsDe(renameEdits(ctx, 'tcSituacion', api, { annotations: true }));
    const texto = aplicar(edits);
    expect(texto[lineaDe('procedure Revisar')]).toContain('procedure Revisar( tcSituacion as String, tnOrden as Number )');
    expect(texto[lineaDe('"revision de "')]).toContain('"revision de " + tcSituacion');
    expect(texto[lineaDe('this.lcEstado =')]).toContain('this.lcEstado = m.tcSituacion');
    expect(texto[lineaDe('evaluate(')]).toContain('== tcSituacion');
  });

  it('no toca los comentarios, ni otro método, ni la propiedad homónima', () => {
    const texto = aplicar(editsDe(renameEdits(ctxEn('tcEstado as String'), 'tcSituacion', api, { annotations: true })));
    // El comentario del método nombra la variable y queda como estaba.
    expect(texto[lineaDe('* El estado')]).toContain('* El estado tcEstado se guarda');
    // El NOTE, fuera del método, tampoco.
    expect(texto[lineaDe('tcEstado - Estado')]).toContain('tcEstado - Estado');
  });

  it('una local no sale de su método', () => {
    const edits = editsDe(renameEdits(ctxEn('lcDetalle as String'), 'lcTexto', api));
    const propio = lineaDe('procedure Revisar');
    const otro = lineaDe('procedure Informar');
    // declaración, dos asignaciones (izquierda y derecha) y el return.
    expect(edits.length).toBe(5);
    expect(edits.every((e) => e.range.start.line > propio && e.range.start.line < otro)).toBe(true);
  });

  it('el uso dentro de un string viene como cambio a confirmar', () => {
    const edit = renameEdits(ctxEn('tcEstado as String'), 'tcSituacion', api, { annotations: true });
    const enString = editsDe(edit).filter((e) => 'annotationId' in e);
    expect(enString.length).toBe(1);
    expect(enString[0].range.start.line).toBe(lineaDe('evaluate('));
    expect(edit.changeAnnotations?.[ANOTACION_STRING].needsConfirmation).toBe(true);
  });

  it('sin soporte de anotaciones en el cliente, el string no se cambia', () => {
    const edit = renameEdits(ctxEn('tcEstado as String'), 'tcSituacion', api);
    expect(editsDe(edit).some((e) => 'annotationId' in e)).toBe(false);
    expect(edit.changeAnnotations).toBeUndefined();
    expect(aplicar(editsDe(edit))[lineaDe('evaluate(')]).toContain('evaluate( "tcEstado" )');
  });

  it('un método con macros se rechaza entero', () => {
    expect(() => prepareRename(ctxEn('lcValor'), api)).toThrow(CON_MACROS);
    expect(() => renameEdits(ctxEn('lcValor'), 'lcDato', api)).toThrow(RenameError);
  });

  it('rechaza un nombre inválido y uno que ya existe en el método', () => {
    expect(() => renameEdits(ctxEn('tcEstado as String'), '2cosas', api)).toThrow('no es un nombre válido');
    expect(() => renameEdits(ctxEn('tcEstado as String'), 'lc-Estado', api)).toThrow('no es un nombre válido');
    expect(() => renameEdits(ctxEn('tcEstado as String'), 'lcDetalle', api)).toThrow('Ya hay una variable "lcDetalle"');
    expect(() => renameEdits(ctxEn('lcDetalle as String'), 'tnOrden', api)).toThrow('Ya hay un parámetro "tnOrden"');
  });

  it('cambiar solo la caja del nombre no es un choque consigo mismo', () => {
    const edits = editsDe(renameEdits(ctxEn('lcDetalle as String'), 'LcDetalle', api));
    // declaración, dos asignaciones (izquierda y derecha) y el return.
    expect(edits.length).toBe(5);
  });

  it('solo locales y parámetros: método, clase, propiedad, private y sin declaración', () => {
    const casos: [string, number][] = [
      ['Revisar(', 1],
      ['Taller as Custom', 1],
      ['lcEstado = ""', 1],
      ['lcTemporal', 2],
      ['lnSinDeclarar', 1],
    ];
    for (const [needle, occurrence] of casos) {
      expect(() => prepareRename(ctxEn(needle, occurrence), api), needle).toThrow(SOLO_VARIABLES);
    }
  });

  it('desde la declaración también se puede renombrar', () => {
    expect(prepareRename(ctxEn('lcDetalle as String'), api).placeholder).toBe('lcDetalle');
  });
});
