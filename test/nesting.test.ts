import { describe, expect, it } from 'vitest';
import { parsePrg } from '../src/core/parser/prgParser';
import { DEEP_NESTING, DEFAULT_MAX_NESTING, deepNestingDiagnostics, NESTING_KINDS } from '../src/core/features/nesting';
import { CORE_RULES, RuleRegistry } from '../src/core/features/rules';
import { toLspDiagnostic } from '../src/core/features/diagnostics';
import { splitLines } from '../src/core/text/encoding';
import type { HostApi, VfpPlugin } from '../src/core/plugin';
import { coreRuleContext } from './helpers';

const URI = 'file:///c:/x/anidado.prg';
const api = (plugins: VfpPlugin[] = []): HostApi => ({ plugins: () => plugins, index: { getFile: () => undefined } }) as unknown as HostApi;

const metodo = (nombre: string, cuerpo: string[]): string =>
  [`\tfunction ${nombre}() as Void`, ...cuerpo.map((l) => `\t\t${l}`), '\tendfunc'].join('\r\n');

const clase = (...metodos: string[]): string =>
  ['define class Anidada as Custom', ...metodos, 'enddefine', ''].join('\r\n');

/** `n` `if` anidados, con una asignación adentro. */
const ifs = (n: number): string[] => [
  ...Array.from({ length: n }, (_, i) => `if lnX = ${i}`),
  'lnY = 1',
  ...Array.from({ length: n }, () => 'endif'),
];

const avisos = (text: string, max?: number, plugins?: VfpPlugin[]) =>
  deepNestingDiagnostics(URI, text, parsePrg(text, URI), api(plugins), max);

describe('P3.9 (S134): anidamiento de condicionales', () => {
  it('avisa sobre la palabra clave del primer nivel de más, con el nivel y el máximo', () => {
    const text = clase(metodo('Profunda', ifs(4)));
    const d = avisos(text, 3);
    expect(d).toHaveLength(1);
    expect(d[0].code).toBe(DEEP_NESTING);
    expect(d[0].message).toBe('Anidamiento muy profundo: el if de Anidada.Profunda abre el nivel 4 y el máximo es 3.');
    const linea = splitLines(text)[d[0].range.start.line];
    expect(linea.substring(d[0].range.start.character, d[0].range.end.character)).toBe('if');
    // Es el cuarto `if`, no el primero.
    expect(linea.trim()).toBe('if lnX = 3');
  });

  it('información, con el código linkeado a su fila del README', () => {
    const lsp = toLspDiagnostic(avisos(clase(metodo('Profunda', ifs(4))), 3)[0], undefined, coreRuleContext())!;
    expect(lsp.severity).toBe(3); // Information
    expect(lsp.codeDescription!.href).toBe('https://ejemplo.test/README.md#s134');
  });

  it('avisa una sola vez por método: el primer nivel de más y no lo que cuelga de él', () => {
    const d = avisos(clase(metodo('Muy', ifs(8))), 3);
    expect(d).toHaveLength(1);
    expect(d[0].message).toContain('abre el nivel 4');
  });

  it('los tramos de un bloque no suman nivel', () => {
    const cuerpo = [
      'if lnX = 1',
      'if lnY = 2',
      'else',
      'if lnZ = 3',
      'else',
      'lnW = 1',
      'endif',
      'endif',
      'endif',
    ];
    // Tres niveles: `else` es el mismo bloque, no uno nuevo.
    expect(avisos(clase(metodo('Ramas', cuerpo)), 3)).toEqual([]);
    expect(avisos(clase(metodo('Ramas', cuerpo)), 2)).toHaveLength(1);
  });

  it('`do case` cuenta un nivel, y sus `case` no', () => {
    const cuerpo = [
      'do case',
      'case lnX = 1',
      'do case',
      'case lnY = 1',
      'otherwise',
      'lnZ = 1',
      'endcase',
      'otherwise',
      'lnW = 1',
      'endcase',
    ];
    expect(avisos(clase(metodo('Casos', cuerpo)), 2)).toEqual([]);
    const d = avisos(clase(metodo('Casos', cuerpo)), 1);
    expect(d).toHaveLength(1);
    expect(d[0].message).toBe('Anidamiento muy profundo: el do case de Anidada.Casos abre el nivel 2 y el máximo es 1.');
  });

  it('los bucles y el `try` no cuentan', () => {
    const cuerpo = [
      'for lnI = 1 to 10',
      'scan',
      'do while .T.',
      'try',
      'if lnX = 1',
      'lnY = 1',
      'endif',
      'catch',
      'endtry',
      'enddo',
      'endscan',
      'next',
    ];
    expect(avisos(clase(metodo('Bucles', cuerpo)), 1)).toEqual([]);
    expect(NESTING_KINDS).toEqual(['if', 'docase']);
  });

  it('cada método cuenta desde cero, y los comentarios y los TEXT no abren nada', () => {
    const cuerpo = [
      '* if lnX = 1',
      'lnY = "if lnZ = 1"',
      'text to lcPlantilla noshow',
      'if esto no es codigo',
      'endtext',
      ...ifs(2),
    ];
    const text = clase(metodo('Primero', ifs(2)), metodo('Segundo', cuerpo));
    expect(avisos(text, 2)).toEqual([]);
  });

  it('también las funciones y los procedimientos sueltos', () => {
    const text = ['procedure Suelto', ...ifs(3).map((l) => `\t${l}`), 'endproc', ''].join('\r\n');
    const d = avisos(text, 2);
    expect(d).toHaveLength(1);
    expect(d[0].message).toContain('Anidamiento muy profundo: el if de Suelto abre el nivel 3');
  });

  it('un archivo que nadie edita a mano no se analiza', () => {
    const text = clase(metodo('Profunda', ifs(6)));
    expect(avisos(text, 3, [{ id: 'falso', readOnly: () => 'código generado' }])).toEqual([]);
  });

  it('el umbral sale de la regla, y el default son 4 niveles', () => {
    expect(DEFAULT_MAX_NESTING).toBe(4);
    const text = clase(metodo('Profunda', ifs(5)));
    expect(avisos(text)).toHaveLength(1);
    expect(avisos(clase(metodo('Justa', ifs(4))))).toEqual([]);

    const r = new RuleRegistry(CORE_RULES);
    expect(r.numberOption(DEEP_NESTING, 'max', DEFAULT_MAX_NESTING)).toBe(4);
    r.configure({ diagnostics: { rules: { S134: { max: 3 } } } });
    expect(r.numberOption(DEEP_NESTING, 'max', DEFAULT_MAX_NESTING)).toBe(3);
    r.configure({ diagnostics: { rules: { S134: { severity: 'off' } } } });
    expect(r.isOff(DEEP_NESTING)).toBe(true);
  });
});
