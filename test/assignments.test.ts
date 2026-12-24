import { beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { SymbolIndex, LayerInfo } from '../src/core/index/symbolIndex';
import { parsePrg } from '../src/core/parser/prgParser';
import { readPrgSync } from '../src/core/text/encoding';
import { pathToUri } from '../src/core/uri';
import { buildCursorContext, Resolver } from '../src/core/features/resolve';
import type { HostApi, VfpPlugin } from '../src/core/plugin';
import { FIXTURES, posOf } from './helpers';

const WS: LayerInfo = { id: 'ws', label: 'asignaciones', priority: 0, role: 'source' };

const index = new SymbolIndex();
const texts = new Map<string, string>();
let plugins: VfpPlugin[] = [];
const resolver = new Resolver(index, () => plugins, () => api);
const api = { index, resolver, plugins: () => plugins } as unknown as HostApi;

beforeAll(() => {
  const dir = path.join(FIXTURES, 'asignaciones');
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    const text = readPrgSync(p);
    texts.set(f, text);
    index.upsert({ uri: pathToUri(p), parsed: parsePrg(text, pathToUri(p)), layer: WS });
  }
});

function ctxAt(file: string, needle: string, delta = 0, override?: string) {
  const text = override ?? texts.get(file)!;
  const uri = pathToUri(path.join(FIXTURES, 'asignaciones', file));
  return buildCursorContext(uri, text, parsePrg(text, uri), posOf(text, needle, 1, delta), index, WS);
}

/** Clases a las que resuelve una cadena desde la posición del cursor. */
const tipo = (file: string, needle: string, chain: string[], delta = 0, override?: string): string[] | undefined =>
  resolver.resolveChainType(chain, ctxAt(file, needle, delta, override))?.classNames;

describe('tipo deducido de lo que se asigna', () => {
  it('una local sin AS toma la clase de createobject()', () => {
    expect(tipo('Camion.prg', 'loMotor.Arrancar( 1 )', ['loMotor'])).toEqual(['Motor']);
    // Y desde ahí se llega a sus miembros.
    expect(tipo('Camion.prg', 'loMotor.Arrancar( 1 )', ['loMotor', 'Arrancar()'])).toBeUndefined(); // Arrancar devuelve Boolean
    expect(resolver.resolveChainType(['loMotor'], ctxAt('Camion.prg', 'loMotor.Arrancar( 1 )'))!.note).toBe('createobject("Motor")');
  });

  it('la asignación manda sobre el AS de la declaración', () => {
    // `local loDeclarado as Motor`, pero se le asignó un MotorElectrico.
    expect(tipo('Camion.prg', 'loDeclarado.Cargar()', ['loDeclarado'])).toEqual(['MotorElectrico']);
  });

  it('solo mira hacia atrás, dentro del método', () => {
    // Antes de la asignación, en la línea del `local`, todavía no tiene clase.
    expect(tipo('Camion.prg', 'local loMotor, loDeclarado', ['loMotor'], 'local '.length)).toBeUndefined();
    // Parado en el lado izquierdo de su propia asignación sí la toma: es lo que se está escribiendo.
    expect(tipo('Camion.prg', 'loMotor = createobject', ['loMotor'], 'loMotor'.length)).toEqual(['Motor']);
    // `loM` es local de Encadenar: no se ve desde Usar.
    expect(tipo('Camion.prg', 'loMotor.Arrancar( 1 )', ['loM'])).toBeUndefined();
  });

  it('una propiedad asignada en el Init de la clase padre, en otro archivo', () => {
    expect(tipo('Camion.prg', 'this.oMotor.Arrancar( 1 )', ['this', 'oMotor'])).toEqual(['Motor']);
  });

  it('una propiedad asignada dentro de un `with this`, con newobject()', () => {
    expect(tipo('Camion.prg', '.oRepuesto = newobject', ['this', 'oRepuesto'], 20)).toEqual(['MotorElectrico']);
  });

  it('el lado derecho puede ser una llamada con tipo de retorno', () => {
    expect(tipo('Camion.prg', 'loM.Arrancar( 2 )', ['loM'])).toEqual(['Motor']);
  });

  it('una clase COM o .NET (con punto) no inventa un tipo', () => {
    expect(tipo('Camion.prg', 'loHoja.Abrir()', ['loHoja'])).toBeUndefined();
  });

  it('una asignación cíclica no desborda la pila', () => {
    expect(tipo('Motores.prg', 'this.oCiclo = this.oCiclo', ['this', 'oCiclo'], 'this.oCiclo'.length)).toBeUndefined();
  });

  it('lo que el núcleo no conoce lo resuelve el plugin con `assignedFrom`', () => {
    expect(tipo('Camion.prg', 'loPieza.Arrancar( 3 )', ['loPieza'])).toBeUndefined();
    plugins = [
      {
        id: 'prueba',
        assignedFrom: (rhs) => (/CrearPieza\(\s*"Motor"/i.test(rhs) ? { classNames: ['MotorElectrico'], note: 'fábrica' } : undefined),
      },
    ];
    try {
      expect(tipo('Camion.prg', 'loPieza.Arrancar( 3 )', ['loPieza'])).toEqual(['MotorElectrico']);
    } finally {
      plugins = [];
    }
  });
});
