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
export type RuleCategory = 'sintaxis' | 'note' | 'framework' | 'tipos' | 'variables' | 'herencia' | 'estilo';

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
  /**
   * P3.2: el booleano que encendía y apagaba la regla antes de `diagnostics.rules`. `key` es relativo a
   * la sección de configuración (`diagnostics.argumentTypes`) y `default` es el valor que vale cuando
   * la clave no llega, que es también el que decide si la regla está encendida de fábrica: `N1` tiene
   * severidad `warning`, pero no avisa hasta que alguien pone `note.requireCategory` en `true`.
   *
   * Una distribución puede traer otro default en su `package.json`; el de acá solo se usa cuando el
   * cliente no manda la clave. `diagnostics.rules` le gana al booleano en los dos sentidos.
   */
  legacySetting?: { key: string; default: boolean };
}

/**
 * Lo que se configura de una regla (P3.2): una severidad suelta, o un objeto con la severidad y las
 * opciones de la regla. Las dos formas valen desde el principio para que una regla con parámetros
 * —el umbral de un método demasiado largo, por ejemplo— no obligue después a reescribir la
 * configuración de quien ya la tenía escrita.
 *
 * ```jsonc
 * { "T1": "warning", "N5": "off", "S138": { "severity": "warning", "max": 100 } }
 * ```
 */
export type RuleSetting = RuleSeverity | ({ severity?: RuleSeverity } & Record<string, unknown>);

export type RulesConfig = Record<string, RuleSetting>;

/** Lo que vale en `diagnostics.rules`. */
export const RULE_SEVERITIES: readonly RuleSeverity[] = ['off', 'hint', 'information', 'warning', 'error'];

function esSeveridad(v: unknown): v is RuleSeverity {
  return typeof v === 'string' && (RULE_SEVERITIES as readonly string[]).includes(v);
}

/**
 * Un valor de la sección de configuración, aceptando tanto la clave plana (`"index.headersOnly"`) como
 * la anidada. Es la forma en que VS Code entrega las secciones y en la que están escritos los tests.
 */
export function settingAt<T>(raw: Record<string, unknown> | undefined, key: string, def: T): T {
  if (!raw) return def;
  if (key in raw) return raw[key] as T;
  let cur: unknown = raw;
  for (const p of key.split('.')) {
    if (cur && typeof cur === 'object' && p in (cur as Record<string, unknown>)) cur = (cur as Record<string, unknown>)[p];
    else return def;
  }
  return cur as T;
}

/**
 * Las reglas de un host. Es por host y no global: los tests levantan varios, y un registro compartido
 * rechazaría el segundo registro del mismo plugin.
 */
/** Escala de remediación de Sonar, en minutos. Una regla nueva elige uno de estos valores. */
export const REMEDIATION_SCALE: readonly number[] = [5, 10, 20, 60, 180, 480];

const TYPES: readonly RuleType[] = ['bug', 'codeSmell', 'vulnerability'];
const QUALITIES: readonly SoftwareQuality[] = ['reliability', 'maintainability', 'security'];
const LEVELS: readonly ImpactLevel[] = ['blocker', 'high', 'medium', 'low', 'info'];

/**
 * Qué le falta a una definición para ser una regla, o undefined si está completa. Una regla sin
 * impacto, sin costo de remediación o sin ancla no se puede clasificar ni documentar: se rechaza al
 * registrarla, que es cuando el error es barato, y no cuando alguien busca su fila en el README.
 */
function incompleta(def: RuleDef): string | undefined {
  const falta = (que: string): string => `${def.code || '(sin código)'} ${que}`;
  if (!def.code?.trim()) return 'una regla sin código';
  if (!def.title?.trim()) return falta('no tiene título');
  if (!def.docAnchor?.trim()) return falta('no tiene ancla de documentación');
  if (!RULE_SEVERITIES.includes(def.defaultSeverity)) return falta(`tiene una severidad que no existe: "${def.defaultSeverity}"`);
  if (!TYPES.includes(def.type)) return falta(`tiene un tipo que no existe: "${def.type}"`);
  if (!def.impacts?.length) return falta('no dice a qué calidad de software afecta (impacts)');
  for (const i of def.impacts) {
    if (!QUALITIES.includes(i.quality)) return falta(`tiene una calidad que no existe: "${i.quality}"`);
    if (!LEVELS.includes(i.level)) return falta(`tiene un nivel de impacto que no existe: "${i.level}"`);
  }
  if (!REMEDIATION_SCALE.includes(def.remediation)) {
    return falta(`tiene un costo de remediación fuera de la escala de Sonar: ${def.remediation}`);
  }
  return undefined;
}

export class RuleRegistry {
  private readonly byCode = new Map<string, RuleDef>();
  /** Severidad configurada, por código canónico. Lo que no está acá usa `defaultSeverity`. */
  private readonly severities = new Map<string, RuleSeverity>();
  /** Opciones configuradas, por código canónico. */
  private readonly options = new Map<string, Record<string, unknown>>();
  /** Default del booleano viejo que puso esta distribución, por código canónico. */
  private readonly legacyDefaults = new Map<string, boolean>();

  constructor(defs: readonly RuleDef[] = []) {
    this.register(...defs);
  }

  /**
   * Suma reglas. Una regla incompleta, o un código, un alias o un ancla repetidos, son errores de
   * programación, no condiciones de runtime. Primero valida todo y después inserta: si una regla
   * choca, no queda media registrada.
   */
  register(...defs: RuleDef[]): void {
    const nuevas = new Map<string, RuleDef>();
    const anclas = new Map<string, RuleDef>();
    for (const d of this.byCode.values()) anclas.set(d.docAnchor, d);
    for (const def of defs) {
      const falta = incompleta(def);
      if (falta) throw new Error(`Regla inválida: ${falta}.`);
      for (const key of [def.code, ...(def.aliases ?? [])]) {
        const clave = key.toLowerCase();
        const previo = this.byCode.get(clave) ?? nuevas.get(clave);
        if (previo) throw new Error(`Regla duplicada: "${key}" ya está registrada por ${previo.code}.`);
        nuevas.set(clave, def);
      }
      const mismaAncla = anclas.get(def.docAnchor);
      if (mismaAncla && mismaAncla !== def) {
        throw new Error(`Ancla duplicada: "${def.docAnchor}" ya es la de ${mismaAncla.code}.`);
      }
      anclas.set(def.docAnchor, def);
    }
    for (const [clave, def] of nuevas) this.byCode.set(clave, def);
  }

  /**
   * Cambia el valor por defecto del booleano viejo de una regla: lo usa, en `register`, una distribución
   * que viene más exigente que el núcleo. App exige la categoría del `NOTE` y el núcleo no, así que
   * `N1` tiene que estar encendida de fábrica en App y apagada en el núcleo. Es la contracara en código
   * del default que esa distribución declara en su `package.json`, para que el servidor se comporte
   * igual cuando el cliente no manda la clave (MCP, tests).
   */
  setLegacyDefault(code: string, value: boolean): void {
    const def = this.get(code);
    if (!def?.legacySetting) throw new Error(`No hay booleano viejo para la regla "${code}".`);
    // En el registro y no en el `RuleDef`: las definiciones son módulos compartidos entre hosts.
    this.legacyDefaults.set(def.code, value);
  }

  /** La regla de un código, o de uno de sus alias. */
  get(code: string): RuleDef | undefined {
    return this.byCode.get(code.toLowerCase());
  }

  has(code: string): boolean {
    return this.byCode.has(code.toLowerCase());
  }

  /** Severidad con la que se publica, ya configurada, o undefined si el código no está registrado. */
  severityOf(code: string): RuleSeverity | undefined {
    const def = this.get(code);
    if (!def) return undefined;
    return this.severities.get(def.code) ?? def.defaultSeverity;
  }

  /** La severidad que trae la regla, sin la configuración encima. */
  defaultSeverityOf(code: string): RuleSeverity | undefined {
    return this.get(code)?.defaultSeverity;
  }

  /**
   * Si la regla está apagada. Lo consultan las reglas caras antes de trabajar: `toLspDiagnostic`
   * descarta igual lo que vuelve de una regla en `off`, pero calcularlo para tirarlo es tiempo perdido.
   * Un código que no está registrado no está apagado: que no se pueda configurar no lo silencia.
   */
  isOff(code: string): boolean {
    return this.severityOf(code) === 'off';
  }

  /** Las opciones configuradas de la regla, sin la severidad. Vacío si no se configuró ninguna. */
  optionsOf(code: string): Record<string, unknown> {
    const def = this.get(code);
    return (def && this.options.get(def.code)) ?? {};
  }

  /**
   * Opción numérica de una regla (el umbral de `S138`, por ejemplo), o `fallback` si no está o si lo
   * que escribieron no es un entero positivo. Una opción mal escrita no puede apagar la regla en
   * silencio ni hacerla avisar de todo.
   */
  numberOption(code: string, key: string, fallback: number): number {
    const v = this.optionsOf(code)[key];
    return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : fallback;
  }

  /**
   * Aplica la configuración de la sección del host (P3.2). Resuelve, por cada regla y en este orden:
   * lo que diga `diagnostics.rules`, el booleano viejo de `legacySetting` en `false`, y si no, la
   * severidad por defecto. Un código desconocido o una severidad inválida se ignoran y se avisan por
   * `log`: una configuración mal escrita no puede dejar al servidor sin diagnósticos.
   */
  configure(raw: Record<string, unknown> | undefined, log?: (mensaje: string) => void): void {
    this.severities.clear();
    this.options.clear();
    const config = settingAt<RulesConfig>(raw, 'diagnostics.rules', {});
    const configuradas = new Set<string>();
    for (const [code, valor] of Object.entries(config ?? {})) {
      const def = this.get(code);
      if (!def) {
        log?.(`diagnostics.rules: "${code}" no es una regla conocida; se ignora.`);
        continue;
      }
      configuradas.add(def.code);
      if (esSeveridad(valor)) {
        this.severities.set(def.code, valor);
        continue;
      }
      if (!valor || typeof valor !== 'object' || Array.isArray(valor)) {
        log?.(`diagnostics.rules: el valor de "${code}" tiene que ser una severidad o un objeto; se ignora.`);
        configuradas.delete(def.code);
        continue;
      }
      const { severity, ...opciones } = valor as { severity?: unknown } & Record<string, unknown>;
      if (severity !== undefined) {
        if (esSeveridad(severity)) this.severities.set(def.code, severity);
        else log?.(`diagnostics.rules: "${code}" tiene una severidad desconocida ("${String(severity)}"); se usa la de la regla.`);
      }
      if (Object.keys(opciones).length > 0) this.options.set(def.code, opciones);
    }
    // Los booleanos viejos, solo donde `rules` no dijo nada. Apagan y encienden: encender es volver a
    // la severidad de la regla, que es lo que ya hacían.
    for (const def of this.all()) {
      const legacy = def.legacySetting;
      if (!legacy || configuradas.has(def.code)) continue;
      const porDefecto = this.legacyDefaults.get(def.code) ?? legacy.default;
      if (settingAt(raw, legacy.key, porDefecto) === false) this.severities.set(def.code, 'off');
    }
  }

  /** Todas las reglas, una sola vez cada una, en el orden en que se registraron. */
  all(): RuleDef[] {
    return [...new Set(this.byCode.values())];
  }
}

const mantenibilidad = (level: ImpactLevel): RuleImpact[] => [{ quality: 'maintainability', level }];
const confiabilidad = (level: ImpactLevel): RuleImpact[] => [{ quality: 'reliability', level }];

/** Lo que una distribución publica de sus reglas, para contrastarlo con el registro. */
export interface PublishedRuleDocs {
  /** El esquema de `<prefijo>.diagnostics.rules` del `package.json`, tal cual está. */
  schema?: unknown;
  /** El README que lleva la tabla «Reglas de diagnóstico». */
  readme?: string;
  /** Severidad efectiva en esta distribución; sin ella se usa la del `RuleDef`. */
  severityOf?: (code: string) => RuleSeverity | undefined;
}

/** Una fila de la tabla del README: `| <a id="d1"></a>**D1** | regla | severidad | categoría | … |`. */
const FILA_RE = /^\|\s*<a id="([^"]+)"><\/a>\s*\*\*([A-Za-z_]\w*)\*\*\s*\|([^|]*)\|([^|]*)\|([^|]*)\|/gm;
const celda = (s: string): string => s.replace(/\*/g, '').trim();

/**
 * **P3.7**: qué no coincide entre el registro de reglas y lo que la distribución publica —el esquema de
 * `<prefijo>.diagnostics.rules` en su `package.json` y la tabla de reglas de su README—. Devuelve una
 * línea por problema, vacío si está todo bien. Es genérico: lo usan el núcleo y cualquier distribución
 * que sume reglas propias, cada uno con su `package.json` y su README.
 *
 * Qué compara:
 * - el esquema nombra exactamente los códigos y los alias registrados, ni uno más ni uno menos;
 * - la descripción de cada entrada lleva el título de la regla y su severidad **efectiva** (la que el
 *   usuario ve si no configura nada, que con un booleano viejo apagado es `off`);
 * - el README tiene una fila por regla, con su ancla —la que `codeDescription.href` apunta—, su
 *   severidad **por defecto** y su categoría;
 * - el README no documenta reglas que no existen.
 */
export function ruleDocsProblems(rules: readonly RuleDef[], docs: PublishedRuleDocs): string[] {
  const problemas: string[] = [];
  const efectiva = (r: RuleDef): RuleSeverity => docs.severityOf?.(r.code) ?? r.defaultSeverity;

  if (docs.schema !== undefined) {
    const props = (docs.schema as { properties?: Record<string, { markdownDescription?: string; markdownDeprecationMessage?: string }> })?.properties;
    if (!props) {
      problemas.push('el esquema de `diagnostics.rules` no tiene `properties`');
    } else {
      const esperados = new Set(rules.flatMap((r) => [r.code, ...(r.aliases ?? [])]));
      for (const k of Object.keys(props)) {
        if (!esperados.has(k)) problemas.push(`el esquema declara "${k}", que no está en el registro`);
      }
      for (const r of rules) {
        const entrada = props[r.code];
        if (!entrada) {
          problemas.push(`${r.code} no está en el esquema de \`diagnostics.rules\``);
        } else {
          const desc = entrada.markdownDescription ?? '';
          if (!desc.includes(`**${r.title}**`)) problemas.push(`${r.code}: el esquema no dice el título "${r.title}"`);
          if (!desc.includes(`Por defecto: \`${efectiva(r)}\``)) {
            problemas.push(`${r.code}: el esquema no dice que por defecto es \`${efectiva(r)}\``);
          }
        }
        for (const alias of r.aliases ?? []) {
          if (!props[alias]) problemas.push(`${r.code}: el alias "${alias}" no está en el esquema`);
          else if (!props[alias].markdownDeprecationMessage) problemas.push(`${r.code}: el alias "${alias}" no está marcado como obsoleto`);
        }
      }
    }
  }

  if (docs.readme !== undefined) {
    const filas = new Map<string, { anchor: string; severidad: string; categoria: string }>();
    FILA_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = FILA_RE.exec(docs.readme))) {
      filas.set(m[2], { anchor: m[1], severidad: celda(m[4]), categoria: celda(m[5]) });
    }
    const porCodigo = new Map(rules.map((r) => [r.code, r]));
    for (const code of filas.keys()) {
      if (!porCodigo.has(code)) problemas.push(`el README documenta "${code}", que no está en el registro`);
    }
    for (const r of rules) {
      const fila = filas.get(r.code);
      if (!fila) {
        problemas.push(`${r.code} no tiene fila en la tabla de reglas del README`);
        continue;
      }
      if (fila.anchor !== r.docAnchor) problemas.push(`${r.code}: el ancla del README es "${fila.anchor}" y la regla dice "${r.docAnchor}"`);
      if (fila.severidad !== r.defaultSeverity) problemas.push(`${r.code}: el README dice severidad "${fila.severidad}" y la regla dice "${r.defaultSeverity}"`);
      if (fila.categoria !== r.category) problemas.push(`${r.code}: el README dice categoría "${fila.categoria}" y la regla dice "${r.category}"`);
    }
  }

  return problemas;
}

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
    legacySetting: { key: 'note.requireCategory', default: false },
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
    legacySetting: { key: 'note.checkAscii', default: true },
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
    legacySetting: { key: 'note.requireOnPublicMethods', default: false },
    tags: ['documentacion'],
  },
  {
    code: 'N7',
    title: 'Uso de algo marcado [Obsoleto]',
    defaultSeverity: 'hint',
    category: 'note',
    type: 'codeSmell',
    impacts: mantenibilidad('medium'),
    remediation: 10,
    docAnchor: 'n7',
    tags: ['note', 'obsoleto'],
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
    legacySetting: { key: 'diagnostics.argumentTypes', default: true },
    tags: ['tipos'],
    aliases: ['argTypeMismatch'],
  },
  {
    code: 'T2',
    title: 'Tipo asignado distinto del AS de la variable',
    defaultSeverity: 'information',
    category: 'tipos',
    type: 'bug',
    impacts: confiabilidad('medium'),
    remediation: 10,
    docAnchor: 't2',
    tags: ['tipos'],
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
    legacySetting: { key: 'diagnostics.dodefaultArguments', default: true },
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
    legacySetting: { key: 'diagnostics.undeclaredVariables', default: true },
    tags: ['alcance'],
  },
  {
    code: 'L2',
    title: 'Variable local sin usar',
    defaultSeverity: 'hint',
    category: 'variables',
    type: 'codeSmell',
    impacts: mantenibilidad('low'),
    remediation: 5,
    docAnchor: 'l2',
    tags: ['alcance'],
  },
  {
    code: 'S138',
    title: 'Método más largo que el máximo configurado',
    defaultSeverity: 'information',
    category: 'estilo',
    type: 'codeSmell',
    impacts: mantenibilidad('medium'),
    // Partir un método largo es trabajo de una hora, no de cinco minutos. Sonar lo cobra por línea de
    // más (remediación lineal, A13); acá el costo es fijo, como en todas las demás.
    remediation: 60,
    docAnchor: 's138',
    tags: ['estilo'],
  },
  {
    code: 'S134',
    title: 'Condicionales anidadas más profundo que el máximo configurado',
    defaultSeverity: 'information',
    category: 'estilo',
    type: 'codeSmell',
    impacts: mantenibilidad('medium'),
    // Desanidar es reescribir la lógica del método: no son cinco minutos, pero tampoco una tarde.
    remediation: 60,
    docAnchor: 's134',
    tags: ['estilo'],
  },
  {
    code: 'S1',
    title: 'Supresión sin código',
    defaultSeverity: 'information',
    category: 'sintaxis',
    type: 'codeSmell',
    // Apagar en silencio lo que todavía no existe es cómo una regla nueva nace ya ignorada.
    impacts: mantenibilidad('low'),
    remediation: 5,
    docAnchor: 's1',
    tags: ['supresion'],
  },
];
