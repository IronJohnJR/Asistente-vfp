/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

/**
 * Registro único de reglas de diagnóstico (P3.1).
 *
 * Antes cada regla escribía su código y su severidad en el archivo donde vive, y no había ningún lugar
 * donde estuvieran todas juntas. Acá está: es lo que hace posible configurarlas por código (P3.2),
 * suprimirlas (P3.3) y verificar que lo documentado coincide con lo que se emite (P3.7).
 *
 * Los campos de clasificación (`type`, `impacts`, `remediation`) son los que pide la especificación de
 * Sonar para que un analizador externo pueda publicar sus issues. Todavía no los consume nadie: están
 * desde el principio porque sumarlos después costaría tocar todas las reglas y todos sus tests.
 */

/** Severidad efectiva de una regla. `off` significa que el diagnóstico no se publica. */
export type RuleSeverity = 'off' | 'hint' | 'information' | 'warning' | 'error';

/** De qué habla la regla. Sirve para agrupar en la documentación y en la configuración. */
export type RuleCategory = 'sintaxis' | 'note' | 'framework' | 'tipos' | 'variables' | 'herencia';

/** Naturaleza del problema, con los nombres de Sonar. */
export type RuleType = 'bug' | 'codeSmell' | 'vulnerability';

/** Calidad de software afectada, con los nombres de la taxonomía Clean Code. */
export type SoftwareQuality = 'reliability' | 'maintainability' | 'security';

/** Gravedad del impacto sobre esa calidad. */
export type ImpactLevel = 'blocker' | 'high' | 'medium' | 'low' | 'info';

export interface RuleImpact {
  quality: SoftwareQuality;
  level: ImpactLevel;
}

export interface RuleDef {
  /** Código estable, el que ve quien usa la extensión (`D1`, `T1`). */
  code: string;
  /** Nombre corto de la regla, distinto del mensaje del diagnóstico. */
  title: string;
  defaultSeverity: RuleSeverity;
  category: RuleCategory;
  type: RuleType;
  /** Al menos uno. */
  impacts: RuleImpact[];
  /** Cuánto cuesta arreglar una ocurrencia, en minutos (escala de Sonar: 5, 10, 20, 60, 180, 480). */
  remediation: number;
  /** Ancla de su fila en la tabla de reglas del README. */
  docAnchor: string;
  tags?: string[];
  /** Códigos viejos que siguen valiendo en la configuración y en las supresiones. */
  aliases?: string[];
}

/**
 * Las reglas de un host. Es por host y no global: los tests levantan varios, y un registro compartido
 * rechazaría el segundo registro del mismo plugin.
 */
export class RuleRegistry {
  private readonly byCode = new Map<string, RuleDef>();

  constructor(defs: readonly RuleDef[] = []) {
    this.register(...defs);
  }

  /**
   * Suma reglas. Un código o un alias repetido es un error de programación, no una condición de runtime.
   * Primero valida todo y después inserta: si una regla choca, no queda media registrada.
   */
  register(...defs: RuleDef[]): void {
    const nuevas = new Map<string, RuleDef>();
    for (const def of defs) {
      for (const key of [def.code, ...(def.aliases ?? [])]) {
        const clave = key.toLowerCase();
        const previo = this.byCode.get(clave) ?? nuevas.get(clave);
        if (previo) throw new Error(`Regla duplicada: "${key}" ya está registrada por ${previo.code}.`);
        nuevas.set(clave, def);
      }
    }
    for (const [clave, def] of nuevas) this.byCode.set(clave, def);
  }

  /** La regla de un código, o de uno de sus alias. */
  get(code: string): RuleDef | undefined {
    return this.byCode.get(code.toLowerCase());
  }

  has(code: string): boolean {
    return this.byCode.has(code.toLowerCase());
  }

  /** Severidad con la que se publica, o undefined si el código no está registrado. */
  severityOf(code: string): RuleSeverity | undefined {
    return this.get(code)?.defaultSeverity;
  }

  /** Todas las reglas, una sola vez cada una, en el orden en que se registraron. */
  all(): RuleDef[] {
    return [...new Set(this.byCode.values())];
  }
}

const mantenibilidad = (level: ImpactLevel): RuleImpact[] => [{ quality: 'maintainability', level }];
const confiabilidad = (level: ImpactLevel): RuleImpact[] => [{ quality: 'reliability', level }];

/** Las reglas del núcleo: las que entiende cualquier sistema Visual FoxPro. */
export const CORE_RULES: RuleDef[] = [
  {
    code: 'D1',
    title: 'NOTE huérfano',
    defaultSeverity: 'warning',
    category: 'note',
    type: 'codeSmell',
    impacts: mantenibilidad('medium'),
    remediation: 5,
    docAnchor: 'd1',
    tags: ['documentacion'],
  },
  {
    code: 'D2',
    title: "Comentario terminado en ';'",
    defaultSeverity: 'error',
    category: 'sintaxis',
    // La declaración siguiente desaparece al compilar y VFP no avisa: la consecuencia es grave y segura.
    type: 'bug',
    impacts: confiabilidad('blocker'),
    remediation: 5,
    docAnchor: 'd2',
    tags: ['trampa'],
  },
  {
    code: 'N0',
    title: 'Declaración marcada [Obsoleto]',
    defaultSeverity: 'hint',
    category: 'note',
    type: 'codeSmell',
    impacts: mantenibilidad('info'),
    remediation: 10,
    docAnchor: 'n0',
    tags: ['obsoleto'],
  },
  {
    code: 'N1',
    title: 'NOTE sin categoría válida',
    defaultSeverity: 'warning',
    category: 'note',
    type: 'codeSmell',
    impacts: mantenibilidad('low'),
    remediation: 5,
    docAnchor: 'n1',
    tags: ['convencion'],
  },
  {
    code: 'N2',
    title: '"Parametros:" no coincide con la firma',
    defaultSeverity: 'warning',
    category: 'note',
    type: 'codeSmell',
    impacts: mantenibilidad('medium'),
    remediation: 10,
    docAnchor: 'n2',
    tags: ['documentacion'],
  },
  {
    code: 'N3',
    title: '"Retorna:" incoherente con el tipo de retorno',
    defaultSeverity: 'information',
    category: 'note',
    type: 'codeSmell',
    impacts: mantenibilidad('low'),
    remediation: 5,
    docAnchor: 'n3',
    tags: ['documentacion'],
  },
  {
    code: 'N4',
    title: 'NOTE dentro del cuerpo',
    defaultSeverity: 'warning',
    category: 'note',
    type: 'codeSmell',
    impacts: mantenibilidad('low'),
    remediation: 5,
    docAnchor: 'n4',
    tags: ['documentacion'],
  },
  {
    code: 'N5',
    title: 'Caracteres fuera de ASCII en el NOTE',
    defaultSeverity: 'information',
    category: 'note',
    type: 'codeSmell',
    impacts: mantenibilidad('info'),
    remediation: 5,
    docAnchor: 'n5',
    tags: ['convencion'],
  },
  {
    code: 'N6',
    title: 'Método público de una clase base sin NOTE',
    defaultSeverity: 'information',
    category: 'note',
    type: 'codeSmell',
    impacts: mantenibilidad('low'),
    remediation: 20,
    docAnchor: 'n6',
    tags: ['documentacion'],
  },
  {
    code: 'T1',
    title: 'Tipo de argumento distinto del AS del parámetro',
    defaultSeverity: 'information',
    category: 'tipos',
    type: 'bug',
    impacts: confiabilidad('medium'),
    remediation: 10,
    docAnchor: 't1',
    tags: ['tipos'],
    aliases: ['argTypeMismatch'],
  },
  {
    code: 'A1',
    title: 'Más argumentos que parámetros en dodefault()',
    defaultSeverity: 'warning',
    category: 'herencia',
    type: 'bug',
    impacts: confiabilidad('high'),
    remediation: 10,
    docAnchor: 'a1',
    tags: ['herencia'],
  },
  {
    code: 'L1',
    title: 'Variable no declarada',
    defaultSeverity: 'information',
    category: 'variables',
    type: 'codeSmell',
    impacts: mantenibilidad('medium'),
    remediation: 5,
    docAnchor: 'l1',
    tags: ['alcance'],
  },
];
