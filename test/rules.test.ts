import { describe, expect, it } from 'vitest';
import { CORE_RULES, RuleRegistry, type RuleDef } from '../src/core/features/rules';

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
