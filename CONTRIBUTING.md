# Contribuir a Asistente VFP

Este proyecto tiene **titular único**: las contribuciones de terceros solo se aceptan con cesión
expresa de derechos, porque el autor licencia además el núcleo bajo otros términos para las
extensiones que lo especializan. Antes de abrir un PR, conviene plantear el cambio en un issue.

Lo que sigue es lo que hace falta para trabajar sobre el código.

## Desarrollo

```bash
npm install
npm run build        # esbuild → dist/client.js y dist/server.js
npm test             # vitest
npm run typecheck
npm run package      # genera el .vsix
```

F5 abre un *Extension Development Host*. Medición sobre un repo real:

```bash
VFP_BENCH_ROOT=c:/ruta/a/un/sistema/vfp npx vitest run test/bench.test.ts
```

### Estructura

- `src/core/`: núcleo reutilizable (sin dependencia de `vscode`). Lo importan las extensiones que lo especializan.
  - `text/`: lectura 1252, scanner de strings/comentarios, líneas lógicas (`;`).
  - `parser/`: parser PRG tolerante, parser `NOTE`, Markdown.
  - `index/`: índice de símbolos por capas, escaneo y cache.
  - `features/`: resolución bajo el cursor, inferencia por asignación y providers LSP (completion, referencias, highlight, call hierarchy, inlay hints, CodeLens, semantic tokens, diagnósticos de `NOTE`).
  - `data/`: catálogo de funciones nativas de VFP.
  - `plugin.ts`: puntos de extensión (capas, resolución de tipos y de strings, inferencia de asignaciones, completion, diagnósticos, hover, CodeLens, estilo de plantillas, code actions).
  - `lspHost.ts`: conecta todo al protocolo LSP.
- `src/server/server.ts`: servidor genérico (núcleo sin plugins).
- `src/client/extension.ts`: cliente VS Code.

## Licencia de lo que se aporta

Todo lo que entra queda bajo [Mozilla Public License 2.0](LICENSE), con la autoría conservada.
