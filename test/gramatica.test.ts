import * as fs from 'fs';
import * as path from 'path';
import { createRequire } from 'module';
import { beforeAll, describe, expect, it } from 'vitest';
import * as oniguruma from 'vscode-oniguruma';
import { INITIAL, parseRawGrammar, Registry, type IGrammar } from 'vscode-textmate';

/** La gramática, con el mismo motor que usa VS Code. Si el archivo no es válido, el editor no pinta nada y no avisa. */
const ARCHIVO = path.join(__dirname, '..', 'syntaxes', 'foxpro.tmLanguage.json');
let gramatica: IGrammar;

beforeAll(async () => {
  const wasm = fs.readFileSync(createRequire(__filename).resolve('vscode-oniguruma/release/onig.wasm'));
  await oniguruma.loadWASM(new Uint8Array(wasm).buffer);
  const registry = new Registry({
    onigLib: Promise.resolve({ createOnigScanner: (p) => new oniguruma.OnigScanner(p), createOnigString: (s) => new oniguruma.OnigString(s) }),
    loadGrammar: async () => parseRawGrammar(fs.readFileSync(ARCHIVO, 'utf8'), ARCHIVO),
  });
  gramatica = (await registry.loadGrammar('source.foxpro.asistente'))!;
});

/** Por línea, los scopes de cada tramo. */
function pintar(...lineas: string[]): { texto: string; scopes: string }[][] {
  let estado = INITIAL;
  return lineas.map((l) => {
    const r = gramatica.tokenizeLine(l, estado);
    estado = r.ruleStack;
    return r.tokens.map((t) => ({ texto: l.substring(t.startIndex, t.endIndex), scopes: t.scopes.join(' ') }));
  });
}
const esComentario = (linea: { scopes: string }[]): boolean => linea.every((t) => t.scopes.includes('comment'));

describe('gramática de colores', () => {
  it('es JSON válido', () => {
    expect(() => JSON.parse(fs.readFileSync(ARCHIVO, 'utf8'))).not.toThrow();
  });

  it('un NOTE de varias líneas es comentario entero, y el código que sigue no', () => {
    const r = pintar('\tNOTE\t[Contrato] Resumen. ;', '\t\tParametros: ;', '\t\t\ttcCodigo - Descripcion. ;', '\t\tRetorna: String - Descripcion.', '\tfunction Algo( tcCodigo as String ) as String', '\t\treturn 1');
    expect(r.map((l) => esComentario(l.filter((t) => t.texto.trim())))).toEqual([true, true, true, true, false, false]);
    expect(r[4].find((t) => t.texto === 'Algo')!.scopes).toContain('entity.name.function');
    expect(r[5].find((t) => t.texto === 'return')!.scopes).toContain('keyword.control');
  });

  it('un comentario que no continúa termina en su línea, y uno con `;` sigue', () => {
    const r = pintar('* uno', 'x = 1', '* dos ;', 'sigue', 'x = 2', 'NOTE\tcorto', 'x = 3', '*', 'x = 4');
    expect(r.map((l) => esComentario(l.filter((t) => t.texto.trim())))).toEqual([true, false, true, true, false, true, false, true, false]);
  });
});
