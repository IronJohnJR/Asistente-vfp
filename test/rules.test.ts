import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { CORE_RULES, RuleRegistry, ruleDocsProblems, type RuleDef } from '../src/core/features/rules';
import { toLspDiagnostic } from '../src/core/features/diagnostics';
import type { ParseDiagnostic } from '../src/core/model';

const regla = (code: string, extra: Partial<RuleDef> = {}): RuleDef => ({
  code,
  title: `Regla ${code}`,
  defaultSeverity: 'warning',
  category: 'sintaxis',
  type: 'codeSmell',
  impacts: [{ quality: 'maintainability', level: 'low' }],
  remediation: 5,
  docAnchor: code.toLowerCase(),
  ...extra,
});

describe('P3.1: registro de reglas', () => {
  it('rechaza un código repetido, y también un alias que pisa a otra regla', () => {
    const r = new RuleRegistry([regla('X1')]);
    expect(() => r.register(regla('X1'))).toThrow(/X1/);
    expect(() => r.register(regla('X2', { aliases: ['x1'] }))).toThrow(/x1/);
    // Y un alias repetido dentro de la misma tanda.
    expect(() => new RuleRegistry([regla('Y1', { aliases: ['viejo'] }), regla('Y2', { aliases: ['viejo'] })])).toThrow(/viejo/);
    // La regla que falló no queda a medias: X2 no entró.
    expect(r.all().map((d) => d.code)).toEqual(['X1']);
  });

  it('busca por código y por alias, sin importar mayúsculas', () => {
    const r = new RuleRegistry([regla('T9', { aliases: ['nombreViejo'] })]);
    expect(r.get('T9')!.code).toBe('T9');
    expect(r.get('t9')!.code).toBe('T9');
    expect(r.get('nombreviejo')!.code).toBe('T9');
    expect(r.has('NOMBREVIEJO')).toBe(true);
    expect(r.get('inventado')).toBeUndefined();
    expect(r.severityOf('inventado')).toBeUndefined();
    // Una regla con alias aparece una sola vez.
    expect(r.all()).toHaveLength(1);
  });

  it('cada host tiene el suyo: registrar en uno no toca al otro', () => {
    const a = new RuleRegistry(CORE_RULES);
    const b = new RuleRegistry(CORE_RULES);
    a.register(regla('Z1'));
    expect(a.has('Z1')).toBe(true);
    expect(b.has('Z1')).toBe(false);
  });

  it('las reglas del núcleo están completas y no se pisan', () => {
    const codes = CORE_RULES.map((r) => r.code);
    expect(new Set(codes).size).toBe(codes.length);
    const anclas = CORE_RULES.map((r) => r.docAnchor);
    expect(new Set(anclas).size).toBe(anclas.length);
    for (const r of CORE_RULES) {
      expect(r.title, `${r.code} sin título`).not.toBe('');
      expect(r.impacts.length, `${r.code} sin impacto`).toBeGreaterThan(0);
      expect([5, 10, 20, 60, 180, 480], `${r.code}: ${r.remediation} no es un valor de la escala`).toContain(r.remediation);
    }
    // `argTypeMismatch` sigue valiendo: era el código de T1 hasta la 0.4.1.
    expect(new RuleRegistry(CORE_RULES).get('argTypeMismatch')!.code).toBe('T1');
  });
});

describe('P3.2: severidad por regla', () => {
  const nuevo = (): RuleRegistry => new RuleRegistry(CORE_RULES);

  it('`rules` cambia la severidad, y `off` la apaga', () => {
    const r = nuevo();
    expect(r.severityOf('T1')).toBe('information');
    r.configure({ diagnostics: { rules: { T1: 'error', L1: 'off' } } });
    expect(r.severityOf('T1')).toBe('error');
    expect(r.isOff('L1')).toBe(true);
    // Lo que no se nombra queda como estaba.
    expect(r.severityOf('A1')).toBe('warning');
    expect(r.defaultSeverityOf('T1')).toBe('information');
  });

  it('la clave puede venir plana o anidada, y el código por su alias', () => {
    const plana = nuevo();
    plana.configure({ 'diagnostics.rules': { argTypeMismatch: 'error' } });
    expect(plana.severityOf('T1')).toBe('error');
    const anidada = nuevo();
    anidada.configure({ diagnostics: { rules: { t1: 'hint' } } });
    expect(anidada.severityOf('T1')).toBe('hint');
  });

  it('el valor puede ser un objeto con la severidad y las opciones de la regla', () => {
    const r = nuevo();
    r.configure({ diagnostics: { rules: { L1: { severity: 'warning', max: 100 } } } });
    expect(r.severityOf('L1')).toBe('warning');
    expect(r.optionsOf('L1')).toEqual({ max: 100 });
    // Un objeto sin severidad configura opciones y deja la severidad de la regla.
    const soloOpciones = nuevo();
    soloOpciones.configure({ diagnostics: { rules: { L1: { max: 50 } } } });
    expect(soloOpciones.severityOf('L1')).toBe('information');
    expect(soloOpciones.optionsOf('L1')).toEqual({ max: 50 });
    expect(soloOpciones.optionsOf('T1')).toEqual({});
  });

  it('un booleano viejo en `false` apaga la regla, y en `true` la enciende', () => {
    const apagada = nuevo();
    apagada.configure({ diagnostics: { undeclaredVariables: false } });
    expect(apagada.isOff('L1')).toBe(true);
    // N1 viene apagada en el núcleo: su booleano es el que la enciende.
    const sinCategoria = nuevo();
    sinCategoria.configure({});
    expect(sinCategoria.isOff('N1')).toBe(true);
    const conCategoria = nuevo();
    conCategoria.configure({ note: { requireCategory: true } });
    expect(conCategoria.severityOf('N1')).toBe('warning');
  });

  it('`rules` le gana al booleano viejo, en los dos sentidos', () => {
    const enciende = nuevo();
    enciende.configure({ diagnostics: { undeclaredVariables: false, rules: { L1: 'warning' } } });
    expect(enciende.severityOf('L1')).toBe('warning');
    const apaga = nuevo();
    apaga.configure({ note: { requireCategory: true }, diagnostics: { rules: { N1: 'off' } } });
    expect(apaga.isOff('N1')).toBe(true);
    // También cuando `rules` solo trae opciones: lo nombrado en `rules` deja de mirar el booleano.
    const soloOpciones = nuevo();
    soloOpciones.configure({ diagnostics: { undeclaredVariables: false, rules: { L1: { max: 1 } } } });
    expect(soloOpciones.severityOf('L1')).toBe('information');
  });

  it('una distribución puede venir más exigente que el núcleo', () => {
    const r = nuevo();
    r.setLegacyDefault('N1', true);
    r.configure({});
    expect(r.severityOf('N1')).toBe('warning');
    // Y el usuario sigue pudiendo apagarla con cualquiera de las dos formas.
    r.configure({ note: { requireCategory: false } });
    expect(r.isOff('N1')).toBe(true);
    expect(() => r.setLegacyDefault('D1', true)).toThrow(/D1/);
  });

  it('una configuración mal escrita se ignora y se avisa, sin dejar al host sin diagnósticos', () => {
    const r = nuevo();
    const avisos: string[] = [];
    r.configure({ diagnostics: { rules: { Z9: 'error', T1: 'gritando', A1: ['no'], L1: 'off' } } }, (m) => avisos.push(m));
    expect(avisos.some((m) => m.includes('Z9'))).toBe(true);
    expect(avisos.some((m) => m.includes('T1'))).toBe(true);
    expect(avisos.some((m) => m.includes('A1'))).toBe(true);
    expect(r.severityOf('T1')).toBe('information');
    expect(r.severityOf('A1')).toBe('warning');
    // Lo que sí estaba bien escrito se aplicó igual.
    expect(r.isOff('L1')).toBe(true);
  });

  it('configurar de nuevo reemplaza lo anterior, no lo acumula', () => {
    const r = nuevo();
    r.configure({ diagnostics: { rules: { T1: 'error', L1: { max: 9 } } } });
    r.configure({ diagnostics: { rules: { A1: 'off' } } });
    expect(r.severityOf('T1')).toBe('information');
    expect(r.optionsOf('L1')).toEqual({});
    expect(r.isOff('A1')).toBe(true);
  });

  it('un código que no está registrado no está apagado', () => {
    expect(nuevo().isOff('inventado')).toBe(false);
  });

  it('una regla en `off` no se publica, y la configurada sale con su severidad nueva', () => {
    const rules = nuevo();
    rules.configure({ diagnostics: { rules: { L1: 'off', T1: 'error' } } });
    const d = (code: string): ParseDiagnostic => ({
      code,
      message: 'Lo que sea: un detalle.',
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
    });
    expect(toLspDiagnostic(d('L1'), 'vfp', { rules })).toBeUndefined();
    expect(toLspDiagnostic(d('T1'), 'vfp', { rules })!.severity).toBe(1);
    // Y la severidad escrita en el diagnóstico sigue ganando: es para graduar un caso puntual.
    expect(toLspDiagnostic({ ...d('L1'), severity: 'warning' }, 'vfp', { rules })!.severity).toBe(2);
  });
});

/**
 * P3.7: el registro, el `package.json` y el README dicen lo mismo. Una regla nueva que no se declare
 * en los tres lugares rompe acá; el detalle de qué falta sale en el mensaje.
 */
describe('P3.7: registro, package.json y README', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  const conf = Array.isArray(pkg.contributes.configuration) ? pkg.contributes.configuration[0] : pkg.contributes.configuration;
  const schema = conf.properties['vfp.diagnostics.rules'];
  const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
  // Configurado sin nada: así quedan las severidades que ve quien no toca ningún setting, que es
  // lo que el esquema anuncia (con un booleano viejo apagado de fábrica, la regla nace en `off`).
  const registro = new RuleRegistry(CORE_RULES);
  registro.configure({});

  it('las dieciséis reglas del núcleo coinciden en los tres lugares', () => {
    expect(ruleDocsProblems(CORE_RULES, { schema, readme, severityOf: (c) => registro.severityOf(c) })).toEqual([]);
  });

  it('una regla que no está documentada rompe el test', () => {
    const nueva = regla('X9', { title: 'Inventada', docAnchor: 'x9' });
    const problemas = ruleDocsProblems([...CORE_RULES, nueva], { schema, readme });
    expect(problemas).toContain('X9 no está en el esquema de `diagnostics.rules`');
    expect(problemas).toContain('X9 no tiene fila en la tabla de reglas del README');
  });

  it('una severidad o una categoría que no coinciden rompen el test', () => {
    const t1 = CORE_RULES.find((r) => r.code === 'T1')!;
    const cambiada = { ...t1, defaultSeverity: 'error' as const, category: 'variables' as const };
    const otras = CORE_RULES.filter((r) => r.code !== 'T1');
    const problemas = ruleDocsProblems([...otras, cambiada], { schema, readme });
    expect(problemas).toContain('T1: el README dice severidad "information" y la regla dice "error"');
    expect(problemas).toContain('T1: el README dice categoría "tipos" y la regla dice "variables"');
    expect(problemas).toContain('T1: el esquema no dice que por defecto es `error`');
  });

  it('el ancla del README es la que apunta el link del aviso', () => {
    const l1 = CORE_RULES.find((r) => r.code === 'L1')!;
    const movida = { ...l1, docAnchor: 'otra-ancla' };
    const problemas = ruleDocsProblems([...CORE_RULES.filter((r) => r.code !== 'L1'), movida], { readme });
    expect(problemas).toContain('L1: el ancla del README es "l1" y la regla dice "otra-ancla"');
  });

  it('el README no puede documentar una regla que no existe, ni el esquema declararla', () => {
    const sinT2 = CORE_RULES.filter((r) => r.code !== 'T2');
    const problemas = ruleDocsProblems(sinT2, { schema, readme });
    expect(problemas).toContain('el esquema declara "T2", que no está en el registro');
    expect(problemas).toContain('el README documenta "T2", que no está en el registro');
  });

  it('el alias viejo sigue declarado y marcado como obsoleto', () => {
    expect(schema.properties.argTypeMismatch.markdownDeprecationMessage).toContain('T1');
    const sinAlias = { ...schema, properties: { ...schema.properties } };
    delete sinAlias.properties.argTypeMismatch;
    expect(ruleDocsProblems(CORE_RULES, { schema: sinAlias })).toContain('T1: el alias "argTypeMismatch" no está en el esquema');
  });

  it('registrar una regla sin clasificar es un error, no un aviso', () => {
    const r = new RuleRegistry();
    expect(() => r.register(regla('X1', { impacts: [] }))).toThrow(/no dice a qué calidad de software afecta/);
    expect(() => r.register(regla('X2', { remediation: 7 }))).toThrow(/escala de Sonar/);
    expect(() => r.register(regla('X3', { type: 'inventado' as never }))).toThrow(/tipo que no existe/);
    expect(() => r.register(regla('X4', { impacts: [{ quality: 'velocidad' as never, level: 'low' }] }))).toThrow(/calidad que no existe/);
    expect(() => r.register(regla('X5', { impacts: [{ quality: 'security', level: 'altísimo' as never }] }))).toThrow(/nivel de impacto que no existe/);
    expect(() => r.register(regla('X6', { title: '' }))).toThrow(/no tiene título/);
    expect(() => r.register(regla('X7', { docAnchor: '' }))).toThrow(/no tiene ancla/);
    expect(() => r.register(regla('X8', { defaultSeverity: 'grave' as never }))).toThrow(/severidad que no existe/);
    // Y dos reglas no pueden compartir el ancla: el link del aviso llevaría a la fila equivocada.
    expect(() => r.register(regla('X9'), regla('Y9', { docAnchor: 'x9' }))).toThrow(/Ancla duplicada/);
    // Ninguna de las inválidas quedó registrada.
    expect(r.all()).toEqual([]);
  });
});
