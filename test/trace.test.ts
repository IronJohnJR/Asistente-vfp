import { describe, expect, it } from 'vitest';
import type { Connection } from 'vscode-languageserver';
import { formatMs, readTraceMode, Tracer } from '../src/core/trace';
import { LspHost } from '../src/core/lspHost';

/** Reporter de progreso espía. */
interface FakeBar {
  calls: string[];
}

/**
 * Connection mínima: guarda cada handler registrado por el nombre del método (`onHover`, …).
 * `progress` decide qué hace `createWorkDoneProgress`: por defecto falla (no hay barra).
 */
function fakeConnection(progress?: { bar: FakeBar; delayMs?: number; never?: boolean }): {
  connection: Connection;
  handlers: Map<string, (...args: unknown[]) => unknown>;
  log: string[];
} {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const log: string[] = [];
  const createWorkDoneProgress = async (): Promise<unknown> => {
    if (!progress) throw new Error('sin progreso');
    if (progress.never) return new Promise(() => undefined);
    if (progress.delayMs) await new Promise((r) => setTimeout(r, progress.delayMs));
    const bar = progress.bar;
    return {
      begin: (title: string) => bar.calls.push(`begin:${title}`),
      report: (pct: number) => bar.calls.push(`report:${pct}`),
      done: () => bar.calls.push('done'),
    };
  };
  const sub = (prefix: string): Record<string, unknown> =>
    new Proxy(
      {},
      {
        get: (_t, prop: string) => (h: (...args: unknown[]) => unknown) => {
          handlers.set(`${prefix}.${prop}`, h);
          return { dispose: () => undefined };
        },
      },
    );
  const base: Record<string, unknown> = {
    console: { log: (m: string) => log.push(m), error: (m: string) => log.push(m), warn: () => undefined, info: () => undefined },
    // Catch-all: cada namespace de `languages` (typeHierarchy, semanticTokens, …) se arma al pedirlo,
    // para que agregar uno nuevo en el núcleo no rompa este doble.
    languages: new Proxy({} as Record<string, unknown>, {
      get: (t, prop: string) => (t[prop] ??= sub(prop)),
    }),
    workspace: { getConfiguration: async () => [] },
    window: { createWorkDoneProgress },
    sendDiagnostics: () => undefined,
    listen: () => undefined,
    onRequest: (method: string, h: (...args: unknown[]) => unknown) => handlers.set(String(method), h),
  };
  const connection = new Proxy(base, {
    get: (t, prop: string) => {
      if (prop in t) return t[prop];
      return (h: (...args: unknown[]) => unknown) => {
        handlers.set(prop, h);
        return { dispose: () => undefined };
      };
    },
  }) as unknown as Connection;
  return { connection, handlers, log };
}

describe('P1.0: Tracer', () => {
  it('formatMs usa un decimal abajo de 10 ms y entero arriba', () => {
    expect(formatMs(0.42)).toBe('0.4');
    expect(formatMs(9.5)).toBe('9.5');
    expect(formatMs(10)).toBe('10');
    expect(formatMs(42.4)).toBe('42');
  });

  it('readTraceMode solo acepta "timing"', () => {
    expect(readTraceMode('timing')).toBe('timing');
    expect(readTraceMode('off')).toBe('off');
    expect(readTraceMode(undefined)).toBe('off');
    // `vfp.trace.server` deja un objeto en la clave `trace`: no enciende la traza de tiempos.
    expect(readTraceMode({ server: 'verbose' })).toBe('off');
  });

  it('con "off" el envoltorio no registra nada y devuelve el mismo resultado', async () => {
    const lines: string[] = [];
    const tracer = new Tracer((m) => lines.push(m));
    const handler = tracer.handler('hover', async (_p: unknown) => 'ok');
    expect(await handler({ textDocument: { uri: 'file:///c:/x/mensajes.prg' } })).toBe('ok');
    expect(lines).toEqual([]);
  });

  it('con "timing" registra el handler, el tiempo y el archivo', async () => {
    const lines: string[] = [];
    const tracer = new Tracer((m) => lines.push(m));
    tracer.setMode('timing');
    const handler = tracer.handler('completion', async (_p: unknown) => []);
    await handler({ textDocument: { uri: 'file:///c:/x/mensajes.prg' } });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\[timing] completion \d+(\.\d+)? ms mensajes\.prg$/);
  });

  it('mide los handlers síncronos y los que fallan, sin tragarse el error', () => {
    const lines: string[] = [];
    const tracer = new Tracer((m) => lines.push(m));
    tracer.setMode('timing');
    expect(tracer.handler('workspaceSymbol', (_p: unknown) => 3)({ query: 'x' })).toBe(3);
    expect(lines[0]).toMatch(/^\[timing] workspaceSymbol \d+(\.\d+)? ms$/);
    expect(() =>
      tracer.handler('references', (_p: unknown) => {
        throw new Error('roto');
      })({ textDocument: { uri: 'file:///c:/x/a.prg' } }),
    ).toThrow('roto');
    expect(lines[1]).toMatch(/^\[timing] references \d+(\.\d+)? ms a\.prg$/);
  });

  it('toma el archivo del item en las jerarquías de llamadas', async () => {
    const lines: string[] = [];
    const tracer = new Tracer((m) => lines.push(m));
    tracer.setMode('timing');
    await tracer.handler('callHierarchy/incoming', async (_p: unknown) => [])({ item: { uri: 'file:///c:/x/uso.prg' } });
    expect(lines[0]).toContain('uso.prg');
  });
});

describe('P1.0: handlers del núcleo', () => {
  const uri = 'file:///c:/no-existe/mensajes.prg';
  const params = { textDocument: { uri }, position: { line: 0, character: 0 } };

  it('con "timing" cada request del núcleo deja una línea; con "off" ninguna', async () => {
    const { connection, handlers, log } = fakeConnection();
    const host = new LspHost(connection, { configSection: 'app' });
    host.start();

    await handlers.get('onHover')!(params);
    await handlers.get('onDefinition')!(params);
    expect(log.filter((l) => l.startsWith('[timing]'))).toEqual([]);

    host.tracer.setMode('timing');
    await handlers.get('onHover')!(params);
    await handlers.get('onDefinition')!(params);
    await handlers.get('onDocumentSymbol')!(params);
    await handlers.get('onSignatureHelp')!(params);
    await handlers.get('typeHierarchy.onPrepare')!(params);
    await handlers.get('onReferences')!({ ...params, context: { includeDeclaration: true } });
    await handlers.get('onDocumentHighlight')!(params);
    await handlers.get('callHierarchy.onPrepare')!(params);
    const timing = log.filter((l) => l.startsWith('[timing]'));
    expect(timing.map((l) => l.split(' ')[1])).toEqual([
      'hover',
      'definition',
      'documentSymbol',
      'signatureHelp',
      'typeHierarchy/prepare',
      'references',
      'documentHighlight',
      'callHierarchy/prepare',
    ]);
    for (const l of timing) expect(l).toMatch(/ \d+(\.\d+)? ms mensajes\.prg$/);
  });

  it('el envoltorio no cambia la respuesta del handler', async () => {
    const { connection, handlers } = fakeConnection();
    const host = new LspHost(connection, { configSection: 'app' });
    host.start();
    host.tracer.setMode('timing');
    expect(await handlers.get('onHover')!(params)).toBeNull();
    expect(await handlers.get('onDefinition')!(params)).toEqual([]);
  });
});

describe('H7: la barra de progreso no bloquea el indexado', () => {
  it('indexa sin esperar a que el cliente cree la barra', async () => {
    // El cliente nunca contesta: antes el indexado se quedaba esperando acá.
    const { connection } = fakeConnection({ bar: { calls: [] }, never: true });
    const host = new LspHost(connection, { configSection: 'app' });
    const corrio = await Promise.race([
      host.reindex().then(() => 'indexó'),
      new Promise((r) => setTimeout(() => r('se colgó'), 3000)),
    ]);
    expect(corrio).toBe('indexó');
  }, 10_000);

  it('no muestra la barra cuando el trabajo termina rápido, pero cierra el token', async () => {
    const bar: FakeBar = { calls: [] };
    const { connection } = fakeConnection({ bar });
    const host = new LspHost(connection, { configSection: 'app' });
    await host.reindex();
    // El token tarda un tick en resolver; `done` se encola detrás.
    await new Promise((r) => setTimeout(r, 50));
    expect(bar.calls).toEqual(['done']);
  });

  it('si el cliente falla, el indexado termina igual', async () => {
    const { connection } = fakeConnection();
    const host = new LspHost(connection, { configSection: 'app' });
    await expect(host.reindex()).resolves.toBeUndefined();
  });
});

describe('H7: la barra sigue apareciendo cuando el trabajo es largo', () => {
  it('se muestra si el indexado supera el umbral y se cierra al terminar', async () => {
    const bar: FakeBar = { calls: [] };
    const { connection } = fakeConnection({ bar });
    const host = new LspHost(connection, {
      configSection: 'app',
      plugins: [{ id: 'lento', afterIndex: () => new Promise((r) => setTimeout(r, 2700)) }],
    });
    await host.reindex();
    await new Promise((r) => setTimeout(r, 50));
    expect(bar.calls[0]).toMatch(/^begin:/);
    expect(bar.calls[bar.calls.length - 1]).toBe('done');
  }, 15_000);
});
