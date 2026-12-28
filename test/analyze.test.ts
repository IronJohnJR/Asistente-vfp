import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CancellationToken, Connection } from 'vscode-languageserver';
import type { Diagnostic } from 'vscode-languageserver-types';
import { LspHost } from '../src/core/lspHost';
import type { RootSpec, VfpPlugin } from '../src/core/plugin';
import { pathToUri } from '../src/core/uri';

/** Lo que el host publicó, por URI: el último envío gana, como en el cliente. */
type Publicado = Map<string, Diagnostic[]>;

interface Barra {
  calls: string[];
}

function fakeConnection(publicado: Publicado, barra: Barra): {
  connection: Connection;
  handlers: Map<string, (...args: never[]) => unknown>;
} {
  const handlers = new Map<string, (...args: never[]) => unknown>();
  const sub = (prefix: string): Record<string, unknown> =>
    new Proxy(
      {},
      {
        get: (_t, prop: string) => (h: (...args: never[]) => unknown) => {
          handlers.set(`${prefix}.${prop}`, h);
          return { dispose: () => undefined };
        },
      },
    );
  const base: Record<string, unknown> = {
    console: { log: () => undefined, error: () => undefined, warn: () => undefined, info: () => undefined },
    languages: new Proxy({} as Record<string, unknown>, { get: (t, prop: string) => (t[prop] ??= sub(prop)) }),
    workspace: { getConfiguration: async () => [] },
    window: {
      createWorkDoneProgress: async () => {
        throw new Error('sin barra');
      },
      attachWorkDoneProgress: (token: string | number | undefined) => ({
        begin: (t: string) => barra.calls.push(`begin:${token}:${t}`),
        report: (pct: number, msg: string) => barra.calls.push(`report:${pct}:${msg}`),
        done: () => barra.calls.push('done'),
      }),
    },
    sendDiagnostics: (p: { uri: string; diagnostics: Diagnostic[] }) => publicado.set(p.uri, p.diagnostics),
    listen: () => undefined,
    onRequest: (m: string, h: (...args: never[]) => unknown) => handlers.set(String(m), h),
  };
  const connection = new Proxy(base, {
    get: (t, prop: string) =>
      prop in t ? t[prop] : (h: (...args: never[]) => unknown) => (handlers.set(prop, h), { dispose: () => undefined }),
  }) as unknown as Connection;
  return { connection, handlers };
}

const CON_AVISO = [
  '* NOTE Clase de prueba.',
  'define class Cosa as Custom',
  '\tfunction Hacer() as Void',
  '\t\tlnTotal = 1',
  '\tendfunc',
  'enddefine',
  '',
].join('\r\n');

const OTRA = ['define class Otra as Custom', '\tfunction Nada() as Void', '\tendfunc', 'enddefine', ''].join('\r\n');

describe('P3.5: analizar el workspace', () => {
  let dir = '';
  let fuentes = '';
  let externas = '';

  const uriDe = (p: string): string => pathToUri(p);

  function host(extra?: Partial<VfpPlugin>): {
    host: LspHost;
    publicado: Publicado;
    barra: Barra;
    handlers: Map<string, (...args: never[]) => unknown>;
  } {
    const publicado: Publicado = new Map();
    const barra: Barra = { calls: [] };
    const { connection, handlers } = fakeConnection(publicado, barra);
    const roots = async (): Promise<RootSpec[]> => [
      { path: fuentes, layer: { id: 'src', label: 'Fuentes', priority: 0, role: 'source', quality: 'fuente' } },
      { path: externas, layer: { id: 'ext', label: 'Externas', priority: 5, role: 'downstream', quality: 'fuente' } },
    ];
    const plugin: VfpPlugin = { id: 'test', roots, ...extra };
    const h = new LspHost(connection, { configSection: 'app', requestPrefix: 'app', plugins: [plugin] });
    h.start();
    return { host: h, publicado, barra, handlers };
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vfp-analyze-'));
    fuentes = path.join(dir, 'fuentes');
    externas = path.join(dir, 'externas');
    fs.mkdirSync(fuentes);
    fs.mkdirSync(externas);
    fs.writeFileSync(path.join(fuentes, 'Cosa.prg'), CON_AVISO);
    fs.writeFileSync(path.join(fuentes, 'Otra.prg'), OTRA);
    fs.writeFileSync(path.join(externas, 'Lejana.prg'), CON_AVISO);
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('analiza las fuentes sin abrirlas y publica sus avisos', async () => {
    const { host: h, publicado } = host();
    await h.reindex();
    const r = await h.analyzeWorkspace();

    expect(r.files).toBe(2);
    expect(r.cancelled).toBe(false);
    expect(r.skipped).toBe(0);
    expect(r.diagnostics).toBeGreaterThan(0);
    expect([...publicado.keys()].sort()).toEqual([uriDe(path.join(fuentes, 'Cosa.prg')), uriDe(path.join(fuentes, 'Otra.prg'))].sort());
    const cosa = publicado.get(uriDe(path.join(fuentes, 'Cosa.prg')))!;
    expect(cosa.map((d) => d.code)).toContain('L1');
  });

  it('no toca las capas que no son fuente ni lo que un plugin marca de solo lectura', async () => {
    const { host: h, publicado } = host({ readOnly: (uri) => (/Otra\.prg$/i.test(uri) ? 'un archivo generado' : undefined) });
    await h.reindex();
    const r = await h.analyzeWorkspace();

    expect(r.files).toBe(1);
    expect([...publicado.keys()]).toEqual([uriDe(path.join(fuentes, 'Cosa.prg'))]);
  });

  it('cuenta como salteado lo que ya no se puede leer', async () => {
    const { host: h } = host();
    await h.reindex();
    fs.rmSync(path.join(fuentes, 'Otra.prg'));
    const r = await h.analyzeWorkspace();

    expect(r.files).toBe(1);
    expect(r.skipped).toBe(1);
  });

  it('informa el avance sobre el token del cliente', async () => {
    const { host: h, barra } = host();
    await h.reindex();
    await h.analyzeWorkspace({ workDoneToken: 'tk' });

    expect(barra.calls[0]).toBe('begin:tk:Analizando el workspace…');
    expect(barra.calls.filter((c) => c.startsWith('report:')).length).toBeGreaterThan(0);
    expect(barra.calls.at(-1)).toBe('done');
  });

  it('se corta con el token de cancelación y cierra la barra', async () => {
    const { host: h, publicado, barra } = host();
    await h.reindex();
    const token = { isCancellationRequested: true, onCancellationRequested: () => ({ dispose: () => undefined }) } as unknown as CancellationToken;
    const r = await h.analyzeWorkspace({ workDoneToken: 'tk', token });

    expect(r.cancelled).toBe(true);
    expect(r.files).toBe(0);
    expect(publicado.size).toBe(0);
    expect(barra.calls.at(-1)).toBe('done');
  });

  it('un archivo abierto no lo publica el análisis, pero al cerrarlo recupera lo analizado', async () => {
    const { host: h, publicado, handlers } = host();
    await h.reindex();
    const uri = uriDe(path.join(fuentes, 'Cosa.prg'));
    await handlers.get('onDidOpenTextDocument')!({ textDocument: { uri, languageId: 'foxpro', version: 1, text: CON_AVISO } } as never);
    // `schedule` publica en el próximo tick.
    await new Promise((r) => setTimeout(r, 50));
    const abiertos = publicado.get(uri)!.length;
    publicado.clear();

    const r = await h.analyzeWorkspace();
    expect(r.files).toBe(2);
    // El abierto lo maneja el recálculo en vivo: el análisis no lo vuelve a publicar.
    expect(publicado.has(uri)).toBe(false);

    await handlers.get('onDidCloseTextDocument')!({ textDocument: { uri } } as never);
    expect(publicado.get(uri)!.length).toBe(abiertos);
  });

  it('limpiar vacía lo publicado y el reindexado también', async () => {
    const { host: h, publicado } = host();
    await h.reindex();
    await h.analyzeWorkspace();
    publicado.clear();

    expect(h.clearAnalysis()).toBe(2);
    expect([...publicado.values()].every((d) => d.length === 0)).toBe(true);
    expect(publicado.size).toBe(2);
    // Y una segunda vez ya no hay nada que limpiar.
    expect(h.clearAnalysis()).toBe(0);

    await h.analyzeWorkspace();
    publicado.clear();
    await h.reindex();
    expect([...publicado.values()].every((d) => d.length === 0)).toBe(true);
    expect(publicado.size).toBe(2);
  });

  it('la request del cliente pasa el token de progreso y el de cancelación', async () => {
    const { host: h, handlers, barra } = host();
    await h.reindex();
    const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => undefined }) } as unknown as CancellationToken;
    const r = (await handlers.get('app/analyze')!({ workDoneToken: 'req' } as never, token as never)) as { files: number };
    expect(r.files).toBe(2);
    expect(barra.calls[0]).toContain('begin:req');
    expect((await handlers.get('app/clearDiagnostics')!(undefined as never)) as { files: number }).toEqual({ files: 2 });
  });
});
