# Contribuir a Asistente VFP

Este proyecto tiene **titular único**: las contribuciones de terceros solo se aceptan con cesión
expresa de derechos, porque el autor licencia además el núcleo bajo otros términos para las
extensiones que lo especializan. Antes de abrir un PR, conviene plantear el cambio en un issue.

Lo que sigue es lo que hace falta para trabajar sobre el código.

## Desarrollo

El análisis vive en [Asistente-core](https://github.com/IronJohnJR/Asistente-core), que tiene que estar
clonado **en la carpeta hermana** `../Asistente-core`. npm lo enlaza y esbuild lo empaqueta dentro del
`.vsix`. La versión 0.5.x de uno va con la 0.5.x del otro.

```bash
(cd ../Asistente-core && npm install)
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

- `../Asistente-core`: parser, índice, resolución de tipos, reglas y sus correcciones. Una regla nueva va ahí;
  acá se documenta en el README y el `package.json`, y `test/rules.test.ts` compara los tres.
- `src/lsp/`: el servidor de lenguaje. No calcula diagnósticos: los pide con `analyzeFile` y los traduce.
  - `lspHost.ts`: conecta todo al protocolo LSP.
  - `plugin.ts`: `HostApi` y `VfpPlugin`, los puntos de extensión del núcleo más los del editor.
  - `diagnostics.ts`, `codeActions.ts`: adaptadores de avisos y correcciones al formato del editor.
  - el resto, un archivo por función del editor (completion, rename, CodeLens, semantic tokens…).
- `src/core/index.ts`: fachada con el núcleo y el servidor en un solo import, para las extensiones que
  especializan esta.
- `src/server/server.ts`: servidor genérico (sin plugins).
- `src/client/extension.ts`: cliente VS Code.

## Licencia de lo que se aporta

Todo lo que entra queda bajo [Mozilla Public License 2.0](LICENSE), con la autoría conservada.
