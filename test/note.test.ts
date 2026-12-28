import { beforeAll, describe, expect, it } from 'vitest';
import { SymbolIndex, LayerInfo } from '../src/core/index/symbolIndex';
import { parsePrg } from '../src/core/parser/prgParser';
import { splitLines, readPrgSync } from '../src/core/text/encoding';
import { pathToUri } from '../src/core/uri';
import { buildCursorContext } from '../src/core/features/resolve';
import { noteCodeActions, noteDiagnostics, reclassifyNoteDiagnostics, type NoteSettings } from '../src/core/features/noteDiagnostics';
import { toLspDiagnostic } from '../src/core/features/diagnostics';
import { CORE_RULES, RuleRegistry } from '../src/core/features/rules';
import { coreRuleContext, fixturePath, posOf } from './helpers';

const WS: LayerInfo = { id: 'ws', label: 'notas', priority: 0, role: 'source' };
const index = new SymbolIndex();

/** Defaults del núcleo: no exigen nada más que ASCII. */
const NEUTRO: NoteSettings = { categories: [], requireCategory: false, checkAscii: true, requireOnPublicMethods: false };
/** Una configuración que sí exige, como la de un equipo con convención propia. */
const EXIGENTE: NoteSettings = { categories: ['Contrato', 'Gotcha'], requireCategory: true, checkAscii: true, requireOnPublicMethods: true };

const URI = 'file:///c:/notas/Caso.prg';

function diags(text: string, s: NoteSettings) {
  const parsed = parsePrg(text, URI);
  return noteDiagnostics({ uri: URI, parsed, layer: WS }, splitLines(text), s, index);
}

const codes = (text: string, s: NoteSettings): string[] => diags(text, s).map((d) => d.code);

const TRAMPA = fixturePath('misc/NoteTrampa.prg');

beforeAll(() => {
  // Para N6 hace falta que la clase tenga descendientes.
  const base = 'define class Base as Custom\r\n\tfunction Publico() as Void\r\n\tendfunc\r\n\tfunction Init() as Void\r\n\tendfunc\r\n\tprotected function Interno() as Void\r\n\tendfunc\r\nenddefine\r\n';
  const hija = 'define class Hija as Base of Base.prg\r\nenddefine\r\n';
  index.upsert({ uri: 'file:///c:/notas/Base.prg', parsed: parsePrg(base, 'file:///c:/notas/Base.prg'), layer: WS });
  index.upsert({ uri: 'file:///c:/notas/Hija.prg', parsed: parsePrg(hija, 'file:///c:/notas/Hija.prg'), layer: WS });
});

describe('reglas de la convención NOTE', () => {
  it('N1: la categoría solo se exige si está configurada', () => {
    const text = 'NOTE\tSin categoria.\r\nfunction Algo() as Void\r\nendfunc\r\n';
    expect(codes(text, NEUTRO)).not.toContain('N1');
    const d = diags(text, EXIGENTE).find((x) => x.code === 'N1')!;
    expect(d.message).toContain('[Contrato] [Gotcha]');
    const desconocida = diags('NOTE\t[Otra] Algo.\r\nfunction Algo() as Void\r\nendfunc\r\n', EXIGENTE).find((x) => x.code === 'N1')!;
    expect(desconocida.message).toContain('Categoría de NOTE desconocida: [Otra]');
    expect(codes('NOTE\t[Gotcha] Algo.\r\nfunction Algo() as Void\r\nendfunc\r\n', EXIGENTE)).not.toContain('N1');
  });

  it('N2: los parámetros del NOTE contra los de la firma', () => {
    const text =
      'NOTE\t[Gotcha] Algo. ;\r\n\t\tParametros: ;\r\n\t\t\ttcUno - Uno. ;\r\n\t\t\ttcSobra - No esta en la firma.\r\nfunction Algo( tcUno as String, tnDos as Integer ) as Void\r\nendfunc\r\n';
    const n2 = diags(text, NEUTRO).filter((d) => d.code === 'N2');
    expect(n2).toHaveLength(2);
    expect(n2.map((d) => d.message).join(' ')).toContain('tnDos');
    expect(n2.map((d) => d.message).join(' ')).toContain('tcSobra');
  });

  it('N3: "Retorna:" contra el tipo de retorno', () => {
    const sobra = 'NOTE\t[Gotcha] Algo. ;\r\n\t\tRetorna: Void - nada.\r\nfunction Algo() as Void\r\nendfunc\r\n';
    expect(diags(sobra, NEUTRO).find((d) => d.code === 'N3')!.message).toContain('declarado "as Void"');
    const falta = 'NOTE\t[Gotcha] Algo.\r\nfunction Algo() as String\r\nendfunc\r\n';
    expect(diags(falta, NEUTRO).find((d) => d.code === 'N3')!.message).toContain('devuelve String');
  });

  it('N5: solo ASCII, y se puede apagar', () => {
    const text = 'NOTE\t[Gotcha] Acentuación.\r\nfunction Algo() as Void\r\nendfunc\r\n';
    expect(codes(text, NEUTRO)).toContain('N5');
    expect(codes(text, { ...NEUTRO, checkAscii: false })).not.toContain('N5');
  });

  it('N0: lo marcado [Obsoleto] se tacha en su declaración', () => {
    const text = readPrgSync(TRAMPA);
    const parsed = parsePrg(text, pathToUri(TRAMPA));
    const d = noteDiagnostics({ uri: pathToUri(TRAMPA), parsed, layer: WS }, splitLines(text), NEUTRO, index).find((x) => x.code === 'N0')!;
    expect(d.message).toContain('Sumar');
    expect(new RuleRegistry(CORE_RULES).severityOf('N0')).toBe('hint');
    expect(d.tags).toEqual([2]);
  });

  it('N6: método público de una clase con descendientes, solo si se pide', () => {
    const text = 'define class Base as Custom\r\n\tfunction Publico() as Void\r\n\tendfunc\r\n\tfunction Init() as Void\r\n\tendfunc\r\n\tprotected function Interno() as Void\r\n\tendfunc\r\nenddefine\r\n';
    expect(codes(text, NEUTRO)).not.toContain('N6');
    const n6 = diags(text, EXIGENTE).filter((d) => d.code === 'N6');
    // Init es del ciclo de vida de VFP e Interno no es público.
    expect(n6.map((d) => d.message)).toEqual(['Método público sin NOTE: Base.Publico es público en una clase con descendientes.']);
  });

  it('N4: un NOTE dentro del cuerpo reemplaza al D1 del parser', () => {
    const text = 'function X\r\n\tNOTE dentro\r\n\treturn 1\r\nendfunc\r\n';
    const parsed = parsePrg(text, URI);
    const out = reclassifyNoteDiagnostics(parsed.diagnostics, parsed);
    expect(out.map((d) => d.code)).toEqual(['N4']);
    expect(out[0].message).toBe('NOTE dentro del cuerpo de una función: el NOTE documenta declaraciones, y dentro del cuerpo van && o *!*.');
  });
});

describe('quick fixes de NOTE', () => {
  const ctxDe = (text: string, needle: string) => {
    const parsed = parsePrg(text, URI);
    return buildCursorContext(URI, text, parsed, posOf(text, needle), index, WS);
  };

  it('agrega los parámetros que faltan, respetando los `;` y la indentación', () => {
    const text =
      'NOTE\t[Gotcha] Algo. ;\r\n\t\tParametros: ;\r\n\t\t\ttcUno - Uno.\r\nfunction Algo( tcUno as String, tnDos as Integer ) as Void\r\nendfunc\r\n';
    const d = diags(text, NEUTRO).map((x) => toLspDiagnostic(x, undefined, coreRuleContext())!);
    const n2 = d.filter((x) => x.code === 'N2' && (x.data as { kind?: string })?.kind === 'noteAddParams');
    const actions = noteCodeActions(URI, n2, n2[0].range, text, undefined, NEUTRO);
    const add = actions.find((a) => a.title.includes('tnDos'))!;
    expect(add.edit!.changes![URI][0].newText).toMatch(/tcUno - Uno\. ;\r\n\t+tnDos - Descripción\.$/);
  });

  it('ofrece cada categoría configurada', () => {
    const text = 'NOTE\tSin categoria.\r\nfunction Algo() as Void\r\nendfunc\r\n';
    const n1 = diags(text, EXIGENTE).map((x) => toLspDiagnostic(x, undefined, coreRuleContext())!).filter((x) => x.code === 'N1');
    const actions = noteCodeActions(URI, n1, n1[0].range, text, undefined, EXIGENTE);
    expect(actions.map((a) => a.title)).toEqual(['NOTE: usar categoría [Contrato]', 'NOTE: usar categoría [Gotcha]']);
    expect(actions[0].edit!.changes![URI][0].newText).toBe('NOTE\t[Contrato] Sin categoria.');
  });

  it('genera el NOTE desde la firma, con los parámetros y el retorno', () => {
    const text = 'function Algo( tcA as String ) as String\r\n\treturn tcA\r\nendfunc\r\n';
    const pos = posOf(text, 'function Algo');
    const actions = noteCodeActions(URI, [], { start: pos, end: pos }, text, ctxDe(text, 'function Algo'), EXIGENTE);
    const g = actions.find((a) => a.title.startsWith('Generar NOTE'))!;
    expect(g.title).toBe('Generar NOTE desde la firma de Algo');
    expect(g.edit!.changes![URI][0].newText).toBe(
      'NOTE\t[Contrato] Resumen de qué hace. ;\r\n\t\tParametros: ;\r\n\t\t\ttcA - Descripción. ;\r\n\t\tRetorna: String - Descripción.\r\n',
    );
    // Sin categorías configuradas queda un hueco para escribirla.
    const neutro = noteCodeActions(URI, [], { start: pos, end: pos }, text, ctxDe(text, 'function Algo'), NEUTRO);
    expect(neutro.find((a) => a.title.startsWith('Generar NOTE'))!.edit!.changes![URI][0].newText).toContain('[Categoria]');
  });

  it('el NOTE se inserta antes de las etiquetas *-- @tag', () => {
    const text = '*-- @prueba\r\nfunction Algo() as Void\r\nendfunc\r\n';
    const pos = posOf(text, 'function Algo');
    const actions = noteCodeActions(URI, [], { start: pos, end: pos }, text, ctxDe(text, 'function Algo'), NEUTRO);
    const g = actions.find((a) => a.title.startsWith('Generar NOTE'))!;
    expect(g.edit!.changes![URI][0].range.start.line).toBe(0);
  });
});
