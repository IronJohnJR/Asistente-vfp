import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

/**
 * `language-configuration.json` lo lee VS Code, no el servidor: si una expresión regular no compila,
 * descarta la regla **sin avisar**. Este test es el único guard que tiene el archivo.
 */

interface Regex {
  pattern: string;
  flags?: string;
}
type Patron = string | Regex;

interface LanguageConfig {
  wordPattern?: Patron;
  folding?: { markers?: { start: Patron; end: Patron } };
  indentationRules?: { increaseIndentPattern: Patron; decreaseIndentPattern: Patron };
  onEnterRules?: { beforeText: Patron; afterText?: Patron; action: { indent: string; appendText?: string; removeText?: number } }[];
}

const ARCHIVO = path.join(__dirname, '..', 'language-configuration.json');

const leer = (p: string): LanguageConfig => JSON.parse(fs.readFileSync(p, 'utf8')) as LanguageConfig;

function compilar(p: Patron): RegExp {
  return typeof p === 'string' ? new RegExp(p) : new RegExp(p.pattern, p.flags);
}

/** Todas las expresiones regulares del archivo, con un nombre para el mensaje de error. */
function patrones(cfg: LanguageConfig): [string, Patron][] {
  const out: [string, Patron][] = [];
  if (cfg.wordPattern) out.push(['wordPattern', cfg.wordPattern]);
  if (cfg.folding?.markers) {
    out.push(['folding.markers.start', cfg.folding.markers.start], ['folding.markers.end', cfg.folding.markers.end]);
  }
  if (cfg.indentationRules) {
    out.push(
      ['increaseIndentPattern', cfg.indentationRules.increaseIndentPattern],
      ['decreaseIndentPattern', cfg.indentationRules.decreaseIndentPattern],
    );
  }
  (cfg.onEnterRules ?? []).forEach((r, i) => {
    out.push([`onEnterRules[${i}].beforeText`, r.beforeText]);
    if (r.afterText) out.push([`onEnterRules[${i}].afterText`, r.afterText]);
  });
  return out;
}

const nucleo = leer(ARCHIVO);

describe('language-configuration.json', () => {
  it('todas las expresiones regulares compilan en JavaScript', () => {
    for (const [nombre, p] of patrones(nucleo)) {
      expect(() => compilar(p), nombre).not.toThrow();
    }
  });

  it('la regla de Enter continúa el bloque NOTE (P1.5)', () => {
    const regla = (nucleo.onEnterRules ?? [])[0];
    expect(regla).toBeDefined();
    const re = compilar(regla.beforeText);
    expect(re.test('NOTE\t[Contrato] Resumen. ;')).toBe(true);
    expect(re.test('\tNOTE\t[Contrato] Resumen. ;')).toBe(true);
    expect(re.test('\t\tnote esto sigue ;')).toBe(true);
    expect(re.test('\t\tNOTE Resumen. ;   ')).toBe(true);
    // La línea nueva conserva la sangría del NOTE y suma los dos tabs de la convención.
    expect(regla.action).toEqual({ indent: 'none', appendText: '\t\t' });
  });

  it('la regla no toca el código ni los NOTE que terminan el bloque', () => {
    const re = compilar((nucleo.onEnterRules ?? [])[0].beforeText);
    expect(re.test('\tlcX = 1 + ;')).toBe(false);
    expect(re.test('\tthis.Informar( lcEstado, ;')).toBe(false);
    expect(re.test('\tNOTE\t[Contrato] Resumen.')).toBe(false);
    expect(re.test('\ttext to lcTexto noshow')).toBe(false);
    expect(re.test('\tnotes = 1 ;')).toBe(false);
  });

  it('las reglas de indentación reconocen los bloques, en cualquier caja', () => {
    const sube = compilar(nucleo.indentationRules!.increaseIndentPattern);
    const baja = compilar(nucleo.indentationRules!.decreaseIndentPattern);
    expect(sube.test('\tDEFINE CLASS Camion as Custom')).toBe(true);
    expect(sube.test('\tprotected function Arrancar()')).toBe(true);
    expect(sube.test('\t\tIF lnX > 0')).toBe(true);
    expect(sube.test('\t\tlcTexto = 1')).toBe(false);
    expect(baja.test('\tENDDEFINE')).toBe(true);
    expect(baja.test('\t\tendif')).toBe(true);
  });
});
