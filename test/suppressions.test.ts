import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SUPPRESS_PREFIX,
  NEVER_SUPPRESSED,
  scanSuppressions,
  suppressFix,
  suppressionsOf,
} from '../src/core/features/suppressions';
import { CORE_RULES, RuleRegistry } from '../src/core/features/rules';
import type { Diagnostic } from 'vscode-languageserver-types';

const APP = ['app', DEFAULT_SUPPRESS_PREFIX];
const lineas = (s: string): string[] => s.split('\n');
const mapa = (s: string, prefijos = APP) => suppressionsOf(lineas(s), prefijos, new RuleRegistry(CORE_RULES)).map;

describe('P3.3: supresión desde el código', () => {
  it('`disable-next-line` calla la línea de abajo, y solo el código nombrado', () => {
    const m = mapa(['* app-disable-next-line T1', 'this.Metodo( lnValor )', 'otra = 1'].join('\n'));
    expect(m.has(1, 'T1')).toBe(true);
    expect(m.has(1, 'L1')).toBe(false);
    // Ni la propia línea de la directiva ni la de más abajo.
    expect(m.has(0, 'T1')).toBe(false);
    expect(m.has(2, 'T1')).toBe(false);
  });

  it('`disable-line` calla su propia línea, también escrita con `&&`', () => {
    const m = mapa('lnTotal = 0   && app-disable-line L1');
    expect(m.has(0, 'L1')).toBe(true);
    expect(m.has(0, 'T1')).toBe(false);
  });

  it('varios códigos, separados por coma o por espacio, sin importar mayúsculas', () => {
    const m = mapa(['* app-disable-next-line T1, l1 a1', 'x = 1'].join('\n'));
    for (const code of ['T1', 'L1', 'A1']) expect(m.has(1, code), code).toBe(true);
    expect(m.has(1, 'N1')).toBe(false);
  });

  it('un alias nombra a su regla: `argTypeMismatch` calla `T1`', () => {
    const m = mapa(['* app-disable-next-line argTypeMismatch', 'x = 1'].join('\n'));
    expect(m.has(1, 'T1')).toBe(true);
  });

  it('`disable` abre un tramo y `enable` lo corta', () => {
    const m = mapa(['* app-disable T1', 'a = 1', 'b = 2', '* app-enable T1', 'c = 3'].join('\n'));
    expect(m.has(1, 'T1')).toBe(true);
    expect(m.has(2, 'T1')).toBe(true);
    // Desde el `enable`, inclusive, vuelve a avisar.
    expect(m.has(3, 'T1')).toBe(false);
    expect(m.has(4, 'T1')).toBe(false);
    // Y el tramo no se lleva puestas las otras reglas.
    expect(m.has(2, 'L1')).toBe(false);
  });

  it('un `disable` sin `enable` llega hasta el final del archivo', () => {
    const m = mapa(['a = 1', '* app-disable L1', 'b = 2', 'c = 3'].join('\n'));
    expect(m.has(0, 'L1')).toBe(false);
    expect(m.has(3, 'L1')).toBe(true);
  });

  it('un comentario dentro de un string no suprime nada', () => {
    const m = mapa(['lcTexto = "* app-disable-next-line T1"', 'x = 1'].join('\n'));
    expect(m.has(1, 'T1')).toBe(false);
  });

  it('`D2` no se puede suprimir: es un error de compilación', () => {
    expect(NEVER_SUPPRESSED).toContain('D2');
    const m = mapa(['* app-disable-next-line D2', 'x = 1', '* app-disable D2', 'y = 2'].join('\n'));
    expect(m.has(1, 'D2')).toBe(false);
    expect(m.has(3, 'D2')).toBe(false);
  });

  it('el prefijo del núcleo vale siempre; el de la distribución, solo donde se declara', () => {
    const conApp = mapa(['* vfp-disable-next-line T1', 'x = 1'].join('\n'));
    expect(conApp.has(1, 'T1')).toBe(true);
    const soloNucleo = mapa(['* app-disable-next-line T1', 'x = 1'].join('\n'), [DEFAULT_SUPPRESS_PREFIX]);
    expect(soloNucleo.has(1, 'T1')).toBe(false);
  });

  it('una directiva sin códigos no suprime nada y avisa con S1', () => {
    const r = suppressionsOf(lineas(['* app-disable-next-line', 'x = 1'].join('\n')), APP);
    expect(r.diagnostics).toHaveLength(1);
    expect(r.diagnostics[0].code).toBe('S1');
    expect(r.diagnostics[0].range.start.line).toBe(0);
    expect(r.map.has(1, 'T1')).toBe(false);
    // Y una bien escrita no avisa.
    expect(suppressionsOf(lineas('* app-disable-next-line T1'), APP).diagnostics).toHaveLength(0);
  });

  it('lo que no es una directiva se deja en paz', () => {
    const { directives } = scanSuppressions(lineas(['* Un comentario cualquiera', '* app-nada T1', 'x = 1'].join('\n')), APP);
    expect(directives).toHaveLength(0);
  });
});

describe('P3.3: el quick fix que suprime', () => {
  const diag = (code: string, line: number): Diagnostic => ({
    code,
    message: 'Lo que sea: un detalle.',
    range: { start: { line, character: 2 }, end: { line, character: 8 } },
  });

  it('inserta la directiva arriba, con la misma indentación', () => {
    const texto = ['function Hacer()', '\t\tlnTotal = 0', 'endfunc'];
    const fix = suppressFix('file:///x.prg', diag('L1', 1), texto, 'app')!;
    expect(fix.title).toBe('Suprimir L1 en esta línea');
    const edit = fix.edit!.changes!['file:///x.prg'][0];
    expect(edit.newText).toBe('\t\t* app-disable-next-line L1\n');
    expect(edit.range.start).toEqual({ line: 1, character: 0 });
  });

  it('si ya hay una directiva arriba, le suma el código en vez de escribir otra', () => {
    const texto = ['* app-disable-next-line T1', 'lnTotal = 0'];
    const fix = suppressFix('file:///x.prg', diag('L1', 1), texto, 'app')!;
    const edit = fix.edit!.changes!['file:///x.prg'][0];
    expect(edit.newText).toBe(', L1');
    expect(edit.range.start).toEqual({ line: 0, character: texto[0].length });
  });

  it('no ofrece nada si el código ya está suprimido, ni para `D2`', () => {
    expect(suppressFix('file:///x.prg', diag('T1', 1), ['* app-disable-next-line T1', 'x = 1'], 'app')).toBeUndefined();
    expect(suppressFix('file:///x.prg', diag('D2', 0), ['x = 1'], 'app')).toBeUndefined();
  });

  it('respeta el fin de línea del archivo', () => {
    const fix = suppressFix('file:///x.prg', diag('L1', 0), ['x = 1'], 'vfp', '\r\n')!;
    expect(fix.edit!.changes!['file:///x.prg'][0].newText).toBe('* vfp-disable-next-line L1\r\n');
  });
});
