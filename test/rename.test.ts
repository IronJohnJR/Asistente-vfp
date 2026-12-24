import { beforeAll, describe, expect, it } from 'vitest';
import { AnnotatedTextEdit, TextDocumentEdit, TextEdit } from 'vscode-languageserver-types';
import * as path from 'path';
import { SymbolIndex, LayerInfo } from '../src/core/index/symbolIndex';
import { buildCursorContext, Resolver } from '../src/core/features/resolve';
import {
  ANOTACION_HEURISTICO,
  ANOTACION_STRING,
  CON_MACROS,
  NO_CLASES,
  prepareRename,
  readOnlyReason,
  receptorDesconocido,
  renameEdits,
  RenameError,
  renameWarning,
  SOLO_SOPORTADOS,
} from '../src/core/features/rename';
import type { HostApi, VfpPlugin } from '../src/core/plugin';
import { parseFixture, posOf } from './helpers';

const WS: LayerInfo = { id: 'ws', label: 'base', priority: 0, role: 'source' };
const ARCHIVOS = ['Taller.prg', 'Familia.prg', 'MotorElectrico.prg', 'FamiliaUsos.prg'];

const index = new SymbolIndex();
let plugins: VfpPlugin[] = [];
const resolver = new Resolver(index, () => plugins, () => api);
const porUri = new Map<string, string>();
const api = {
  index,
  resolver,
  plugins: () => plugins,
  getText: async (uri: string) => porUri.get(uri),
} as unknown as HostApi;

const archivos = new Map<string, ReturnType<typeof parseFixture>>();

beforeAll(() => {
  for (const nombre of ARCHIVOS) {
    const f = parseFixture(`rename/${nombre}`);
    archivos.set(nombre, f);
    porUri.set(f.uri, f.text);
    index.upsert({ uri: f.uri, parsed: f.parsed, layer: WS });
  }
});

const uriDe = (nombre: string): string => archivos.get(nombre)!.uri;
const lineasDe = (nombre: string): string[] => archivos.get(nombre)!.text.split(/\r\n|\n/);

/** Contexto con el cursor sobre la aparición `n` de la palabra, corrido `delta` caracteres. */
function ctxEn(nombre: string, needle: string, delta = 1, occurrence = 1) {
  const f = archivos.get(nombre)!;
  const position = posOf(f.text, needle, occurrence, delta);
  return buildCursorContext(f.uri, f.text, f.parsed, position, index, WS);
}

const ctxTaller = (needle: string, occurrence = 1, delta = 1) => ctxEn('Taller.prg', needle, delta, occurrence);

type Edicion = TextEdit | AnnotatedTextEdit;

/** Ediciones de un archivo dentro del WorkspaceEdit. */
function editsDe(edit: { documentChanges?: unknown[] }, nombre = 'Taller.prg'): Edicion[] {
  const cambios = (edit.documentChanges ?? []) as TextDocumentEdit[];
  return (cambios.find((c) => c.textDocument.uri === uriDe(nombre))?.edits ?? []) as Edicion[];
}

const archivosTocados = (edit: { documentChanges?: unknown[] }): string[] =>
  ((edit.documentChanges ?? []) as TextDocumentEdit[]).map((c) => path.basename(c.textDocument.uri)).sort();

/** Texto resultante de aplicar las ediciones (de atrás para adelante, para no correr los rangos). */
function aplicar(edits: Edicion[], nombre = 'Taller.prg'): string[] {
  const out = lineasDe(nombre);
  for (const e of [...edits].sort((a, b) => b.range.start.line - a.range.start.line || b.range.start.character - a.range.start.character)) {
    const l = out[e.range.start.line];
    out[e.range.start.line] = l.slice(0, e.range.start.character) + e.newText + l.slice(e.range.end.character);
  }
  return out;
}

const lineaDe = (needle: string, nombre = 'Taller.prg'): number => lineasDe(nombre).findIndex((l) => l.includes(needle));

describe('rename nivel 1 (P1.7): locales y parámetros', () => {
  it('renombra un parámetro en la firma, el cuerpo y los m.', async () => {
    const ctx = ctxTaller('tcEstado as String');
    expect(prepareRename(ctx, api)).toEqual({
      range: { start: posOf(archivos.get('Taller.prg')!.text, 'tcEstado as String'), end: { line: lineaDe('procedure Revisar'), character: posOf(archivos.get('Taller.prg')!.text, 'tcEstado as String').character + 8 } },
      placeholder: 'tcEstado',
    });
    const r = await renameEdits(ctx, 'tcSituacion', api, { annotations: true });
    const texto = aplicar(editsDe(r.edit));
    expect(texto[lineaDe('procedure Revisar')]).toContain('procedure Revisar( tcSituacion as String, tnOrden as Number )');
    expect(texto[lineaDe('"revision de "')]).toContain('"revision de " + tcSituacion');
    expect(texto[lineaDe('this.lcEstado =')]).toContain('this.lcEstado = m.tcSituacion');
    expect(texto[lineaDe('evaluate(')]).toContain('== tcSituacion');
  });

  it('no toca los comentarios, ni otro método, ni la propiedad homónima', async () => {
    const r = await renameEdits(ctxTaller('tcEstado as String'), 'tcSituacion', api, { annotations: true });
    const texto = aplicar(editsDe(r.edit));
    // El comentario del método nombra la variable y queda como estaba.
    expect(texto[lineaDe('* El estado')]).toContain('* El estado tcEstado se guarda');
    // El NOTE, fuera del método, tampoco.
    expect(texto[lineaDe('tcEstado - Estado')]).toContain('tcEstado - Estado');
  });

  it('una local no sale de su método', async () => {
    const edits = editsDe((await renameEdits(ctxTaller('lcDetalle as String'), 'lcTexto', api)).edit);
    const propio = lineaDe('procedure Revisar');
    const otro = lineaDe('procedure Informar');
    // declaración, dos asignaciones (izquierda y derecha) y el return.
    expect(edits.length).toBe(5);
    expect(edits.every((e) => e.range.start.line > propio && e.range.start.line < otro)).toBe(true);
  });

  it('el uso dentro de un string viene como cambio a confirmar', async () => {
    const r = await renameEdits(ctxTaller('tcEstado as String'), 'tcSituacion', api, { annotations: true });
    const enString = editsDe(r.edit).filter((e) => 'annotationId' in e);
    expect(enString.length).toBe(1);
    expect(enString[0].range.start.line).toBe(lineaDe('evaluate('));
    expect(r.edit.changeAnnotations?.[ANOTACION_STRING].needsConfirmation).toBe(true);
  });

  it('sin soporte de anotaciones en el cliente, el string no se cambia', async () => {
    const r = await renameEdits(ctxTaller('tcEstado as String'), 'tcSituacion', api);
    expect(editsDe(r.edit).some((e) => 'annotationId' in e)).toBe(false);
    expect(r.edit.changeAnnotations).toBeUndefined();
    expect(aplicar(editsDe(r.edit))[lineaDe('evaluate(')]).toContain('evaluate( "tcEstado" )');
  });

  it('un método con macros se rechaza entero', async () => {
    expect(() => prepareRename(ctxTaller('lcValor'), api)).toThrow(CON_MACROS);
    await expect(renameEdits(ctxTaller('lcValor'), 'lcDato', api)).rejects.toThrow(RenameError);
  });

  it('rechaza un nombre inválido y uno que ya existe en el método', async () => {
    await expect(renameEdits(ctxTaller('tcEstado as String'), '2cosas', api)).rejects.toThrow('no es un nombre válido');
    await expect(renameEdits(ctxTaller('tcEstado as String'), 'lc-Estado', api)).rejects.toThrow('no es un nombre válido');
    await expect(renameEdits(ctxTaller('tcEstado as String'), 'lcDetalle', api)).rejects.toThrow('Ya hay una variable "lcDetalle"');
    await expect(renameEdits(ctxTaller('lcDetalle as String'), 'tnOrden', api)).rejects.toThrow('Ya hay un parámetro "tnOrden"');
  });

  it('cambiar solo la caja del nombre no es un choque consigo mismo', async () => {
    const edits = editsDe((await renameEdits(ctxTaller('lcDetalle as String'), 'LcDetalle', api)).edit);
    // declaración, dos asignaciones (izquierda y derecha) y el return.
    expect(edits.length).toBe(5);
  });

  it('una private y una variable sin declarar no se renombran', () => {
    for (const [needle, occurrence] of [['lcTemporal', 2], ['lnSinDeclarar', 1]] as [string, number][]) {
      expect(() => prepareRename(ctxTaller(needle, occurrence), api), needle).toThrow(SOLO_SOPORTADOS);
    }
  });

  it('desde la declaración también se puede renombrar', () => {
    expect(prepareRename(ctxTaller('lcDetalle as String'), api).placeholder).toBe('lcDetalle');
  });
});

const EN_BASE = 'procedure Arrancar'; // Motor
const EN_OVERRIDE = 'procedure Arrancar'; // MotorDiesel (segunda aparición)

describe('rename nivel 2 (P1.8): métodos y propiedades', () => {
  it('un método se renombra en la raíz, en los overrides y en las llamadas tipadas', async () => {
    const ctx = ctxEn('Familia.prg', EN_BASE, 'procedure '.length + 1);
    expect(prepareRename(ctx, api)).toEqual({ range: expect.anything(), placeholder: 'Arrancar' });
    const r = await renameEdits(ctx, 'Encender', api, { annotations: true });
    expect(archivosTocados(r.edit)).toEqual(['Familia.prg', 'FamiliaUsos.prg', 'MotorElectrico.prg']);
    expect(r.clases).toBe(3);

    const familia = aplicar(editsDe(r.edit, 'Familia.prg'), 'Familia.prg');
    expect(familia[lineaDe('procedure Arrancar', 'Familia.prg')]).toContain('procedure Encender(');
    expect(familia.filter((l) => l.includes('procedure Encender(')).length).toBe(2);
    expect(aplicar(editsDe(r.edit, 'MotorElectrico.prg'), 'MotorElectrico.prg').join('\n')).toContain('procedure Encender(');

    const usos = aplicar(editsDe(r.edit, 'FamiliaUsos.prg'), 'FamiliaUsos.prg');
    expect(usos[lineaDe('loMotor.Arrancar', 'FamiliaUsos.prg')]).toContain('loMotor.Encender( 1 )');
    expect(usos[lineaDe('loDiesel.Arrancar', 'FamiliaUsos.prg')]).toContain('loDiesel.Encender( 2 )');
  });

  it('el uso heurístico y el string con el nombre exacto van a confirmar, con anotaciones distintas', async () => {
    const r = await renameEdits(ctxEn('Familia.prg', EN_BASE, 'procedure '.length + 1), 'Encender', api, { annotations: true });
    const confirmar = editsDe(r.edit, 'FamiliaUsos.prg').filter((e): e is AnnotatedTextEdit => 'annotationId' in e);
    const porAnotacion = new Map(confirmar.map((e) => [e.annotationId, e.range.start.line]));
    expect(porAnotacion.get(ANOTACION_HEURISTICO)).toBe(lineaDe('toMotor.Arrancar', 'FamiliaUsos.prg'));
    expect(porAnotacion.get(ANOTACION_STRING)).toBe(lineaDe('pemstatus(', 'FamiliaUsos.prg'));
    expect(r.edit.changeAnnotations?.[ANOTACION_HEURISTICO].needsConfirmation).toBe(true);
    // El literal que solo contiene el nombre no es un uso.
    const usos = aplicar(editsDe(r.edit, 'FamiliaUsos.prg'), 'FamiliaUsos.prg');
    expect(usos[lineaDe('no esta', 'FamiliaUsos.prg')]).toContain('"el metodo Arrancar no esta"');
  });

  it('sin anotaciones del cliente, ni el heurístico ni el string se cambian', async () => {
    const r = await renameEdits(ctxEn('Familia.prg', EN_BASE, 'procedure '.length + 1), 'Encender', api);
    expect(editsDe(r.edit, 'FamiliaUsos.prg').some((e) => 'annotationId' in e)).toBe(false);
    const usos = aplicar(editsDe(r.edit, 'FamiliaUsos.prg'), 'FamiliaUsos.prg');
    expect(usos[lineaDe('toMotor.Arrancar', 'FamiliaUsos.prg')]).toContain('toMotor.Arrancar( 3 )');
  });

  it('una propiedad arrastra su declaración, sus accesores y el .prop del with this', async () => {
    const r = await renameEdits(ctxEn('Familia.prg', 'nPotencia = 0', 1), 'nFuerza', api, { annotations: true });
    const familia = aplicar(editsDe(r.edit, 'Familia.prg'), 'Familia.prg').join('\n');
    expect(familia).toContain('\tnFuerza = 0');
    expect(familia).toContain('procedure nFuerza_Access');
    expect(familia).toContain('procedure nFuerza_Assign');
    expect(familia).toContain('this.nFuerza = m.tnValor');
    expect(familia).toContain('this.nFuerza = this.nFuerza + 1');
    expect(familia).toContain('transform( .nFuerza )');
    // La declaración del override, en el otro archivo.
    expect(aplicar(editsDe(r.edit, 'MotorElectrico.prg'), 'MotorElectrico.prg').join('\n')).toContain('nFuerza = 10');
    expect(aplicar(editsDe(r.edit, 'FamiliaUsos.prg'), 'FamiliaUsos.prg').join('\n')).toContain('? loMotor.nFuerza');
  });

  it('desde un override se cambia igual toda la familia', async () => {
    const r = await renameEdits(ctxEn('Familia.prg', EN_OVERRIDE, 'procedure '.length + 1, 2), 'Encender', api);
    expect(archivosTocados(r.edit)).toEqual(['Familia.prg', 'FamiliaUsos.prg', 'MotorElectrico.prg']);
    expect(aplicar(editsDe(r.edit, 'Familia.prg'), 'Familia.prg').filter((l) => l.includes('procedure Encender(')).length).toBe(2);
  });

  it('un archivo de solo lectura no se edita y queda en los avisos, con su motivo', async () => {
    plugins = [{ id: 'ro', readOnly: (uri) => (/motorelectrico/i.test(uri) ? 'código generado' : undefined) }];
    try {
      const r = await renameEdits(ctxEn('Familia.prg', EN_BASE, 'procedure '.length + 1), 'Encender', api);
      expect(archivosTocados(r.edit)).toEqual(['Familia.prg', 'FamiliaUsos.prg']);
      expect(r.omitidos).toEqual([{ motivo: 'código generado', cantidad: 1 }]);
      expect(renameWarning(r, false)).toContain('Quedó 1 sin cambiar: 1 en código generado');
    } finally {
      plugins = [];
    }
  });

  it('si la raíz está en un archivo que no se puede editar, se rechaza', async () => {
    plugins = [{ id: 'ro', readOnly: (uri) => (/familia\.prg/i.test(uri) ? 'un stub sin fuente' : undefined) }];
    try {
      const ctx = ctxEn('MotorElectrico.prg', EN_BASE, 'procedure '.length + 1);
      expect(() => prepareRename(ctx, api)).toThrow('"Arrancar" se define en un stub sin fuente, que no se puede editar.');
      await expect(renameEdits(ctx, 'Encender', api)).rejects.toThrow(RenameError);
    } finally {
      plugins = [];
    }
  });

  it('rechaza una clase, un receptor desconocido y un procedimiento suelto', () => {
    expect(() => prepareRename(ctxEn('Familia.prg', 'define class Motor', 'define class '.length + 1), api)).toThrow(NO_CLASES);
    expect(() => prepareRename(ctxEn('FamiliaUsos.prg', 'toMotor.Arrancar', 'toMotor.'.length + 1), api)).toThrow(receptorDesconocido('Arrancar'));
  });

  it('rechaza un nombre inválido y uno que ya existe en la familia', async () => {
    const ctx = ctxEn('Familia.prg', EN_BASE, 'procedure '.length + 1);
    await expect(renameEdits(ctx, '1Encender', api)).rejects.toThrow('no es un nombre válido');
    await expect(renameEdits(ctx, 'Informe', api)).rejects.toThrow('Ya hay un miembro "Informe"');
    await expect(renameEdits(ctxEn('Familia.prg', 'nPotencia = 0', 1), 'cEstado', api)).rejects.toThrow('Ya hay un miembro "cEstado"');
  });
});

describe('qué no se puede editar', () => {
  it('el núcleo nombra lo que es de Visual FoxPro, el plugin lo suyo', () => {
    expect(readOnlyReason('vfp-vcx:///c:/app/libreria.vcx/Boton.prg', api)).toBe('una ubicación que no es un archivo del disco');
    expect(readOnlyReason(uriDe('Familia.prg'), api)).toBeUndefined();
    plugins = [{ id: 'ro', readOnly: () => 'un mock de tests' }];
    try {
      expect(readOnlyReason(uriDe('Familia.prg'), api)).toBe('un mock de tests');
    } finally {
      plugins = [];
    }
  });

  it('el aviso junta los motivos y la nota de los repos consumidores', () => {
    const r = { edit: {}, cambios: 14, clases: 3, omitidos: [{ motivo: 'código generado', cantidad: 2 }, { motivo: 'una clase VCX', cantidad: 1 }] };
    const aviso = renameWarning(r, true)!;
    expect(aviso).toContain('Se renombraron 14 lugares. Quedaron 3 sin cambiar: 2 en código generado, 1 en una clase VCX.');
    expect(aviso).toContain('downstreamRoots');
    expect(renameWarning({ edit: {}, cambios: 3, clases: 1, omitidos: [] }, true)).toBeUndefined();
  });
});
