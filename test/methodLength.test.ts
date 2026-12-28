import { describe, expect, it } from 'vitest';
import { parsePrg } from '../src/core/parser/prgParser';
import { codeLines, DEFAULT_MAX_METHOD_LINES, LONG_METHOD, longMethodDiagnostics } from '../src/core/features/methodLength';
import { CORE_RULES, RuleRegistry } from '../src/core/features/rules';
import { toLspDiagnostic } from '../src/core/features/diagnostics';
import { scanLines } from '../src/core/text/scanner';
import { splitLines } from '../src/core/text/encoding';
import type { HostApi, VfpPlugin } from '../src/core/plugin';
import { coreRuleContext } from './helpers';

const URI = 'file:///c:/x/largo.prg';
const api = (plugins: VfpPlugin[] = []): HostApi => ({ plugins: () => plugins, index: { getFile: () => undefined } }) as unknown as HostApi;

/** Un método con `n` líneas de cuerpo, más las dos de la declaración y el cierre. */
const metodo = (nombre: string, cuerpo: string[]): string =>
  [`\tfunction ${nombre}() as Void`, ...cuerpo.map((l) => `\t\t${l}`), '\tendfunc'].join('\r\n');

const clase = (...metodos: string[]): string =>
  ['define class Larga as Custom', ...metodos, 'enddefine', ''].join('\r\n');

const avisos = (text: string, max?: number, plugins?: VfpPlugin[]) =>
  longMethodDiagnostics(URI, text, parsePrg(text, URI), api(plugins), max);

describe('P3.8 (S138): método más largo que el máximo configurado', () => {
  it('avisa sobre el nombre del método, con el largo medido y el umbral', () => {
    const text = clase(metodo('Corta', ['lnX = 1']), metodo('Larga', Array.from({ length: 12 }, (_, i) => `lnX = ${i}`)));
    const d = avisos(text, 10);
    expect(d).toHaveLength(1);
    expect(d[0].code).toBe(LONG_METHOD);
    // 12 del cuerpo + la declaración + el endfunc.
    expect(d[0].message).toBe('Método muy largo: Larga.Larga tiene 14 líneas de código y el máximo es 10.');
    const linea = splitLines(text)[d[0].range.start.line];
    expect(linea.substring(d[0].range.start.character, d[0].range.end.character)).toBe('Larga');
  });

  it('información, con el código linkeado a su fila del README', () => {
    const text = clase(metodo('Larga', Array.from({ length: 12 }, () => 'lnX = 1')));
    const lsp = toLspDiagnostic(avisos(text, 10)[0], undefined, coreRuleContext())!;
    expect(lsp.severity).toBe(3); // Information
    expect(lsp.codeDescription!.href).toBe('https://ejemplo.test/README.md#s138');
  });

  it('los comentarios, las líneas en blanco y los bloques TEXT no cuentan', () => {
    const cuerpo = [
      'lnX = 1',
      '',
      '* un comentario',
      '&& otro',
      'text to lcPlantilla noshow',
      ...Array.from({ length: 20 }, () => 'una línea de plantilla, que no es código'),
      'endtext',
      'lnY = 2',
    ];
    const text = clase(metodo('Documentada', cuerpo));
    // Son 27 líneas físicas de cuerpo y 6 de código (2 asignaciones, text, endtext, function, endfunc).
    const scanned = scanLines(splitLines(text));
    const m = parsePrg(text, URI).classes[0].members[0];
    expect(codeLines(scanned, m)).toBe(6);
    expect(avisos(text, 10)).toEqual([]);
    expect(avisos(text, 5)).toHaveLength(1);
  });

  it('también las funciones y los procedimientos sueltos', () => {
    const text = ['procedure Suelto', ...Array.from({ length: 6 }, () => '\tlnX = 1'), 'endproc', ''].join('\r\n');
    const d = avisos(text, 5);
    expect(d).toHaveLength(1);
    // Sin clase, el símbolo va sin prefijo.
    expect(d[0].message).toContain('Método muy largo: Suelto tiene 8 líneas');
  });

  it('un archivo que nadie edita a mano no se analiza', () => {
    const text = clase(metodo('Larga', Array.from({ length: 12 }, () => 'lnX = 1')));
    expect(avisos(text, 10, [{ id: 'falso', readOnly: () => 'código generado' }])).toEqual([]);
  });

  it('el umbral sale de la regla, y el default son 100 líneas', () => {
    expect(DEFAULT_MAX_METHOD_LINES).toBe(100);
    const text = clase(metodo('Larga', Array.from({ length: 99 }, () => 'lnX = 1')));
    // 99 + 2 = 101 líneas de código: pasa el default por una.
    expect(avisos(text)).toHaveLength(1);
    expect(avisos(text, 101)).toEqual([]);

    const r = new RuleRegistry(CORE_RULES);
    expect(r.numberOption(LONG_METHOD, 'max', DEFAULT_MAX_METHOD_LINES)).toBe(100);
    r.configure({ diagnostics: { rules: { S138: { max: 150 } } } });
    expect(r.numberOption(LONG_METHOD, 'max', DEFAULT_MAX_METHOD_LINES)).toBe(150);
    // Lo que no es un entero positivo se ignora: la regla sigue con su default.
    r.configure({ diagnostics: { rules: { S138: { max: 'muchas' } } } });
    expect(r.numberOption(LONG_METHOD, 'max', DEFAULT_MAX_METHOD_LINES)).toBe(100);
    r.configure({ diagnostics: { rules: { S138: { max: 0 } } } });
    expect(r.numberOption(LONG_METHOD, 'max', DEFAULT_MAX_METHOD_LINES)).toBe(100);
    // Y la severidad y la opción conviven en el mismo objeto.
    r.configure({ diagnostics: { rules: { S138: { severity: 'warning', max: 20 } } } });
    expect(r.severityOf(LONG_METHOD)).toBe('warning');
    expect(r.numberOption(LONG_METHOD, 'max', DEFAULT_MAX_METHOD_LINES)).toBe(20);
  });
});
