import { beforeAll, describe, expect, it } from 'vitest';
import { DiagnosticTag } from 'vscode-languageserver-types';
import { SymbolIndex, type LayerInfo } from '../src/core/index/symbolIndex';
import { parsePrg } from '../src/core/parser/prgParser';
import { buildCursorContext, Resolver } from '../src/core/features/resolve';
import { deprecatedUseDiagnostics } from '../src/core/features/deprecatedUses';
import { removeLocalFix, unusedLocalDiagnostics } from '../src/core/features/unusedLocals';
import { toLspDiagnostic } from '../src/core/features/diagnostics';
import type { HostApi, VfpPlugin } from '../src/core/plugin';
import type { ParseDiagnostic } from '../src/core/model';
import { coreRuleContext } from './helpers';

const WS: LayerInfo = { id: 'ws', label: 'ws', priority: 0, role: 'source' };
const index = new SymbolIndex();
const resolver = new Resolver(index, () => [], () => ({}) as HostApi);
const api = { plugins: () => [] as VfpPlugin[], index } as unknown as HostApi;

const VIEJA = [
  'define class Vieja as Custom',
  '\tNOTE\t[Obsoleto] Ya no se usa.',
  '\tfunction Antigua() as Number',
  '\t\treturn 1',
  '\tendfunc',
  '\tfunction Nueva() as Number',
  '\t\treturn 2',
  '\tendfunc',
  'enddefine',
].join('\n');

const uriVieja = 'file:///c:/t/Vieja.prg';

beforeAll(() => {
  index.upsert({ uri: uriVieja, parsed: parsePrg(VIEJA, uriVieja), layer: WS });
});

const n7 = (text: string, uri = 'file:///c:/t/Uso.prg'): ParseDiagnostic[] => {
  const parsed = parsePrg(text, uri);
  index.upsert({ uri, parsed, layer: WS });
  return deprecatedUseDiagnostics(buildCursorContext(uri, text, parsed, { line: 0, character: 0 }, index, WS), resolver);
};

const l2 = (text: string, uri = 'file:///c:/t/Locales.prg'): ParseDiagnostic[] =>
  unusedLocalDiagnostics(uri, text, parsePrg(text, uri), api);

describe('P3.4 · N7: usos de algo marcado [Obsoleto]', () => {
  it('marca la llamada tipada, no la que no se puede resolver', () => {
    const d = n7(
      [
        'function Usar',
        '\tlocal loX as Vieja',
        '\tloX.Antigua()',
        '\tloX.Nueva()',
        '\tloDesconocido.Antigua()',
        'endfunc',
      ].join('\n'),
    );
    expect(d).toHaveLength(1);
    expect(d[0].code).toBe('N7');
    expect(d[0].range.start.line).toBe(2);
    expect(d[0].message).toBe('Obsoleto: Vieja.Antigua está marcado como [Obsoleto].');
    expect(d[0].tags).toEqual([DiagnosticTag.Deprecated]);
  });

  it('sale como hint, para que el editor lo tache en vez de llenar el panel', () => {
    const d = n7(['function Usar', '\tlocal loX as Vieja', '\tloX.Antigua()', 'endfunc'].join('\n'));
    const lsp = toLspDiagnostic(d[0], 'vfp', coreRuleContext())!;
    expect(lsp.severity).toBe(4);
    expect(lsp.tags).toEqual([DiagnosticTag.Deprecated]);
  });

  it('no marca la declaración: de eso se ocupa N0', () => {
    const d = deprecatedUseDiagnostics(
      buildCursorContext(uriVieja, VIEJA, parsePrg(VIEJA, uriVieja), { line: 0, character: 0 }, index, WS),
      resolver,
    );
    expect(d).toHaveLength(0);
  });

  it('no mira comentarios ni strings', () => {
    const d = n7(
      ['function Usar', '\tlocal loX as Vieja', '\t* loX.Antigua()', '\tlcT = "loX.Antigua()"', '\tloX.Nueva()', 'endfunc'].join('\n'),
    );
    expect(d).toHaveLength(0);
  });

  it('el índice descarta barato lo que no puede ser obsoleto', () => {
    expect(index.maybeDeprecated('Antigua')).toBe(true);
    expect(index.maybeDeprecated('antigua')).toBe(true);
    expect(index.maybeDeprecated('Nueva')).toBe(false);
    expect(index.maybeDeprecated('NoExisteEnNingunLado')).toBe(false);
  });
});

describe('P3.4 · L2: locales declaradas y no usadas', () => {
  it('marca la que no se usa y deja la que sí', () => {
    const d = l2(['function Hacer', '\tlocal lcUsada, lcSobra', '\tlcUsada = 1', '\treturn lcUsada', 'endfunc'].join('\n'));
    expect(d).toHaveLength(1);
    expect(d[0].code).toBe('L2');
    expect(d[0].message).toBe('Variable sin usar: lcSobra se declara y no se usa en el método.');
    expect(d[0].tags).toEqual([DiagnosticTag.Unnecessary]);
  });

  it('no marca los parámetros: la firma puede venir de un override', () => {
    const d = l2(['function Hacer( tcModo as String )', '\tlparameters tcModo', '\treturn 1', 'endfunc'].join('\n'));
    expect(d).toHaveLength(0);
  });

  it('un método con macro o evaluate no se analiza', () => {
    const macro = l2(['function Hacer', '\tlocal lcSobra, lcOtra', '\tlcOtra = "x"', '\t? &lcOtra', 'endfunc'].join('\n'));
    expect(macro).toHaveLength(0);
    const evaluar = l2(['function Hacer', '\tlocal lcSobra', '\t? evaluate( "1 + 1" )', 'endfunc'].join('\n'));
    expect(evaluar).toHaveLength(0);
  });

  it('un uso dentro de un comentario o de un string no cuenta', () => {
    const d = l2(['function Hacer', '\tlocal lcSobra', '\t* lcSobra = 1', '\tlcT = "lcSobra"', 'endfunc'].join('\n'));
    expect(d.map((x) => x.message)).toContain('Variable sin usar: lcSobra se declara y no se usa en el método.');
  });

  it('sale como hint con el tag que la atenúa', () => {
    const d = l2(['function Hacer', '\tlocal lcSobra', '\treturn 1', 'endfunc'].join('\n'));
    const lsp = toLspDiagnostic(d[0], 'vfp', coreRuleContext())!;
    expect(lsp.severity).toBe(4);
    expect(lsp.tags).toEqual([DiagnosticTag.Unnecessary]);
  });
});

describe('P3.4 · el quick fix que quita la local', () => {
  const fixDe = (texto: string[]) => {
    const d = l2(texto.join('\n'));
    const lsp = toLspDiagnostic(d[0], 'vfp', coreRuleContext())!;
    return { fix: removeLocalFix('file:///x.prg', lsp, texto), lsp };
  };

  it('la saca de la lista y deja las demás', () => {
    const texto = ['function Hacer', '\tlocal lcUsada, lcSobra', '\treturn lcUsada', 'endfunc'];
    const edit = fixDe(texto).fix!.edit!.changes!['file:///x.prg'][0];
    expect(edit.newText).toBe('\tlocal lcUsada');
    expect(edit.range.start).toEqual({ line: 1, character: 0 });
  });

  it('si era la única, borra la línea entera', () => {
    const texto = ['function Hacer', '\tlocal lcSobra', '\treturn 1', 'endfunc'];
    const { fix } = fixDe(texto);
    const edit = fix!.edit!.changes!['file:///x.prg'][0];
    expect(edit.newText).toBe('');
    expect(edit.range).toEqual({ start: { line: 1, character: 0 }, end: { line: 2, character: 0 } });
  });

  it('conserva el tipo de las que quedan', () => {
    const texto = ['function Hacer', '\tlocal lcUsada as String, lcSobra as Number', '\treturn lcUsada', 'endfunc'];
    const edit = fixDe(texto).fix!.edit!.changes!['file:///x.prg'][0];
    expect(edit.newText).toBe('\tlocal lcUsada as String');
  });

  it('no ofrece nada para otro diagnóstico', () => {
    expect(removeLocalFix('file:///x.prg', { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, message: '' }, ['x'])).toBeUndefined();
  });
});
