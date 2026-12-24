import { describe, expect, it } from 'vitest';
import { FoldingRange, FoldingRangeKind, SelectionRange } from 'vscode-languageserver-types';
import { SymbolIndex, LayerInfo } from '../src/core/index/symbolIndex';
import { buildCursorContext } from '../src/core/features/resolve';
import { foldingRanges } from '../src/core/features/folding';
import { selectionRanges } from '../src/core/features/selectionRange';
import { loadFixture, parseFixture } from './helpers';

const WS: LayerInfo = { id: 'ws', label: 'base', priority: 0, role: 'source' };
const FIXTURE = 'plegado/Bloques.prg';

const index = new SymbolIndex();
const { text, uri, parsed } = parseFixture(FIXTURE);
index.upsert({ uri, parsed, layer: WS });
const lines = loadFixture(FIXTURE).text.split(/\r\n|\n/);

const ctx = buildCursorContext(uri, text, parsed, { line: 0, character: 0 }, index, WS);
const rangos = foldingRanges(ctx);

/** Línea (0-based) de la primera aparición del texto. */
const lineaDe = (needle: string): number => {
  const i = lines.findIndex((l) => l.includes(needle));
  if (i < 0) throw new Error(`No se encontró "${needle}"`);
  return i;
};

const buscar = (startLine: number): FoldingRange | undefined => rangos.find((r) => r.startLine === startLine);

/** Columna de la primera aparición del texto en su línea. */
const colDe = (line: number, needle: string): number => lines[line].indexOf(needle);

function cadena(linea: number, columna: number): SelectionRange[] {
  const [sel] = selectionRanges(ctx, [{ line: linea, character: columna }], rangos);
  const out: SelectionRange[] = [];
  for (let s: SelectionRange | undefined = sel; s; s = s.parent) out.push(s);
  return out;
}

describe('folding (E2.4)', () => {
  it('pliega la clase hasta la línea anterior a enddefine', () => {
    expect(buscar(lineaDe('define class Camion'))).toEqual({
      startLine: lineaDe('define class Camion'),
      endLine: lineaDe('enddefine') - 1,
    });
  });

  it('pliega un método que cierra con endproc', () => {
    expect(buscar(lineaDe('procedure Arrancar'))).toEqual({
      startLine: lineaDe('procedure Arrancar'),
      endLine: lineaDe('endproc') - 1,
    });
  });

  it('el método sin endproc termina en la última línea con contenido', () => {
    expect(buscar(lineaDe('procedure Informar'))).toEqual({
      startLine: lineaDe('procedure Informar'),
      endLine: lineaDe('? lcMensaje'),
    });
  });

  it('pliega with, los if anidados y el tramo del else', () => {
    expect(buscar(lineaDe('with this'))).toEqual({ startLine: lineaDe('with this'), endLine: lineaDe('endwith') - 1 });
    expect(buscar(lineaDe('if tnFuerza > 0'))).toEqual({ startLine: lineaDe('if tnFuerza > 0'), endLine: lineaDe('else') - 1 });
    expect(buscar(lineaDe('if .nRuedas > 4'))).toEqual({ startLine: lineaDe('if .nRuedas > 4'), endLine: lineaDe('endif') - 1 });
    // El tramo del `else` llega hasta la línea anterior al segundo `endif`.
    const trasElse = rangos.find((r) => r.startLine === lineaDe('else'));
    expect(trasElse?.endLine).toBe(lineaDe('lcEstado = "parado"'));
  });

  it('pliega el do case y un tramo por case', () => {
    expect(buscar(lineaDe('do case'))).toEqual({ startLine: lineaDe('do case'), endLine: lineaDe('endcase') - 1 });
    expect(buscar(lineaDe('case lcEstado == "pesado"'))?.endLine).toBe(lineaDe('case lcEstado == "parado"') - 1);
    expect(buscar(lineaDe('otherwise'))?.endLine).toBe(lineaDe('endcase') - 1);
  });

  it('pliega try y catch como tramos', () => {
    expect(buscar(lineaDe('try'))).toEqual({ startLine: lineaDe('try'), endLine: lineaDe('catch to') - 1 });
    expect(buscar(lineaDe('catch to'))).toEqual({ startLine: lineaDe('catch to'), endLine: lineaDe('endtry') - 1 });
  });

  it('pliega text…endtext y lo de adentro no cierra bloques', () => {
    expect(buscar(lineaDe('text to lcTexto'))).toEqual({
      startLine: lineaDe('text to lcTexto'),
      endLine: lineaDe('endtext') - 1,
    });
    // El `endif` del texto no cerró el if: ese rango terminó en su propio endif.
    expect(buscar(lineaDe('if .nRuedas > 4'))?.endLine).toBeLessThan(lineaDe('text to lcTexto'));
  });

  it('un endwith dentro de un string no cierra nada', () => {
    // El `for` de ese método sigue abierto hasta su `endfor`.
    expect(buscar(lineaDe('for lnI = 1'))).toEqual({ startLine: lineaDe('for lnI = 1'), endLine: lineaDe('endfor') - 1 });
  });

  it('agrupa los comentarios, incluido el NOTE con continuaciones', () => {
    const note = buscar(0);
    expect(note).toEqual({ startLine: 0, endLine: lineaDe('define class Camion') - 1, kind: FoldingRangeKind.Comment });
    const sueltos = buscar(lineaDe('* Comentario suelto'));
    expect(sueltos).toEqual({
      startLine: lineaDe('* Comentario suelto'),
      endLine: lineaDe('* que se pliega'),
      kind: FoldingRangeKind.Comment,
    });
  });

  it('no devuelve rangos de una sola línea', () => {
    expect(rangos.every((r) => r.endLine > r.startLine)).toBe(true);
  });
});

describe('selection range (E2.4)', () => {
  it('sube de la palabra a la sentencia, los if, el método y la clase', () => {
    const linea = lineaDe('lcEstado = "pesado"');
    const pasos = cadena(linea, colDe(linea, 'lcEstado'));
    // Cada paso contiene al anterior.
    for (let i = 1; i < pasos.length; i++) {
      const dentro = pasos[i - 1].range;
      const fuera = pasos[i].range;
      expect(fuera.start.line).toBeLessThanOrEqual(dentro.start.line);
      expect(fuera.end.line).toBeGreaterThanOrEqual(dentro.end.line);
    }
    expect(pasos[0].range).toEqual({
      start: { line: linea, character: colDe(linea, 'lcEstado') },
      end: { line: linea, character: colDe(linea, 'lcEstado') + 'lcEstado'.length },
    });
    const inicios = pasos.map((s) => s.range.start.line);
    expect(inicios).toContain(lineaDe('if .nRuedas > 4'));
    expect(inicios).toContain(lineaDe('if tnFuerza > 0'));
    expect(inicios).toContain(lineaDe('with this'));
    expect(inicios).toContain(lineaDe('procedure Arrancar'));
    expect(inicios).toContain(lineaDe('define class Camion'));
    expect(pasos[pasos.length - 1].range.start).toEqual({ line: 0, character: 0 });
  });

  it('la sentencia incluye las continuaciones con ;', () => {
    const linea = lineaDe('tnFuerza )');
    const pasos = cadena(linea, colDe(linea, 'tnFuerza'));
    const sentencia = pasos.find((s) => s.range.start.line === lineaDe('this.Informar('));
    expect(sentencia?.range.end.line).toBe(linea);
  });

  it('el grupo entre paréntesis es un paso propio', () => {
    const linea = lineaDe('this.Informar(');
    const pasos = cadena(linea, colDe(linea, 'lcEstado'));
    const grupo = pasos.find((s) => s.range.start.line === linea && s.range.start.character === colDe(linea, '('));
    expect(grupo).toBeDefined();
    expect(grupo!.range.end.line).toBe(linea + 1);
  });

  it('la cadena a.b.c es un paso entre la palabra y la sentencia', () => {
    const linea = lineaDe('for lnI = 1');
    const pasos = cadena(linea, colDe(linea, 'nRuedas'));
    expect(pasos[0].range.start.character).toBe(colDe(linea, 'nRuedas'));
    expect(pasos[1].range.start.character).toBe(colDe(linea, 'this.nRuedas'));
  });
});
