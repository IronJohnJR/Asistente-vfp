# Changelog

## 0.5.1 — 30/12/2026

Correcciones que salieron de la primera prueba de la 0.5.0.

- **Regla nueva `M1`**: llamar a un método de la clase sin `this.` no daba ningún aviso ni mostraba los
  parámetros. Ahora avisa, y la corrección rápida agrega `this.`.
- **Un `NOTE` de varias líneas se ve entero como comentario**, también si otra extensión de FoxPro aporta los
  colores. La gramática propia nunca se había cargado, porque el archivo tenía un error de formato.
- **El `NOTE` que genera la extensión, y los snippets, van en ASCII**: antes el texto de ejemplo hacía saltar `N5`.

## 0.5.0 — 30/12/2026

El análisis pasa a un proyecto propio, [Asistente-core](https://github.com/IronJohnJR/Asistente-core),
para poder usarlo también sin editor. **Para quien usa la extensión no cambia nada**: los avisos, las
correcciones y la configuración son los mismos.

- El parser, el índice, la resolución de tipos y las reglas están en Asistente-core, que trae además una
  línea de comandos.
- El servidor de lenguaje queda en `src/lsp`. `src/core/index.ts` sigue exportando todo junto para las
  extensiones que especializan esta.
- Los plugins pueden registrar reglas con `registerRules`, que funciona también sin editor.
- Para compilar hace falta clonar Asistente-core en la carpeta hermana (ver [CONTRIBUTING](CONTRIBUTING.md)).

## 0.4.1 — 28/12/2026

Versión de **reglas de diagnóstico**: los avisos dejan de ser texto suelto y pasan a ser reglas con
código, severidad configurable y documentación propia. Son dieciocho; seis son nuevas.

### Las reglas tienen nombre

- **Un registro único**: cada regla declara su código, su título, su severidad por defecto, su categoría
  y —con el vocabulario de Sonar, para poder exportar los avisos a una herramienta de calidad— un **tipo**
  (`bug`, `codeSmell`, `vulnerability`), uno o más **impactos** (`reliability`, `maintainability`,
  `security`, con nivel) y un **costo de remediación** en minutos. Los tres últimos son obligatorios: una
  regla sin ellos no se registra.
- **El código de cada aviso es un link**: lleva a su fila de la tabla [Reglas de
  diagnóstico](README.md#reglas-de-diagnóstico) del README, donde está qué mira y qué no.
- **Un test de consistencia** compara el registro con el esquema de `vfp.diagnostics.rules` y con esa
  tabla: una regla nueva no puede quedar sin documentar ni sin configurar.
- `argTypeMismatch` pasa a llamarse **`T1`**; el nombre viejo sigue valiendo como alias.

### Severidad por regla y supresión

- **`vfp.diagnostics.rules`**: la severidad de cada regla por código —`{ "T1": "off", "N1": "warning" }`—
  o, para las que tienen umbral, un objeto con opciones: `{ "S138": { "severity": "warning", "max": 150 } }`.
  Las seis claves booleanas de antes (`vfp.diagnostics.argumentTypes`, `vfp.note.requireCategory` y las
  demás) quedan **obsoletas**: siguen funcionando con un alias y se quitan en la versión siguiente.
- **Supresión en el código**: `* vfp-disable-next-line T1`, `&& vfp-disable-line L1` y los tramos
  `vfp-disable` / `vfp-enable`, con el quick fix **Suprimir `X` en esta línea**. Hay que nombrar la regla:
  no existe la supresión «de todo». `D2` no se puede suprimir —es un error de compilación— y una directiva
  sin códigos avisa con la regla nueva **`S1`**.

### Diagnósticos nuevos

- **`L2`** (atenuada): una variable de un `local` que el método nunca usa. No se miran los parámetros —la
  firma puede venir de un override— ni los métodos con macros. Quick fix para sacarla del `local`.
- **`N7`** (tachado): cada uso de algo cuyo `NOTE` empieza con `[Obsoleto]`, resuelto sin heurística.
  `N0` marcaba la declaración; esta marca los lugares donde hay que cambiar algo.
- **`T2`** (información): `lcTexto = 5` cuando `lcTexto` se declaró `as Character`. Se compara igual que
  en `T1`, y el lado derecho tiene que tener un tipo inequívoco: un literal, otra variable con `AS` o una
  sola llamada con `AS` de retorno.
- **`S138`** (información): un método con más de **100 líneas de código** —sin blancos, sin comentarios y
  sin bloques `TEXT`—. El umbral es de la regla: `{ "S138": { "max": 150 } }`.
- **`S134`** (información): un `if` o un `do case` que abre el nivel **5** de condicionales dentro de un
  método. Los tramos (`else`, `case`) no suman, y los bucles y el `try` no cuentan. Avisa una sola vez por
  método, sobre el primer nivel de más.

### Analizar el workspace

- Dos requests nuevos, `<prefijo>/analyze` y `<prefijo>/clearDiagnostics`: calculan los diagnósticos de
  **todos los archivos editables** del índice, no solo los abiertos, con progreso y cancelación, y los
  limpian. Un archivo que se cierra conserva lo que el análisis encontró.

## 0.3.1 — 24/12/2026

Versión de **herencia**: todo lo que se agrega vive en la relación entre una clase y sus ancestros.

### Ayuda al escribir

- **Overrides al escribir `function`**: dentro de una clase con ancestros, al escribir `function`,
  `procedure`, `protected` o `hidden` se ofrecen además los métodos heredados que todavía no se
  sobrescriben, el padre directo primero y alfabéticos dentro de cada ancestro. Se insertan con la firma
  del padre tal cual —modificador, nombres y `AS` de los parámetros, tipo de retorno— y con el
  `dodefault()` ya armado, como placeholder para borrarlo de una tecla.
- **Argumentos de `dodefault(`**: dentro de un `dodefault(` de un método sobrescrito, el primer ítem de la
  completion —preseleccionado— son los parámetros del método que se está escribiendo, recortados a los que
  recibe el del padre.

### Diagnósticos

- **A1** (advertencia): un `dodefault( a, b, c )` que le pasa al método del padre más argumentos que los
  que recibe. Pasar de más da error en tiempo de ejecución; de menos es válido.
- **L1** (información): un método que asigna a una variable que no declaró, con el quick fix **Declarar
  `x` como local**. En VFP eso no es un error —la variable se crea como `PRIVATE`—, y por eso un nombre mal
  escrito no falla: crea otra variable. Solo mira los nombres con la convención de VFP (`lcTexto`,
  `tnValor`) y nunca un archivo que nadie edita a mano.
- **Mensajes parejos**: todos los diagnósticos dicen ahora `<Problema>: <detalle>.` —una etiqueta corta del
  problema, una sola oración de detalle, los símbolos como `Clase.Metodo` y los literales entre comillas—.
  Cambia el texto de D1, D2, N0–N6 y `argTypeMismatch`; ningún código ni severidad cambia.

### Configuración

Dos claves nuevas: `vfp.diagnostics.dodefaultArguments` y `vfp.diagnostics.undeclaredVariables`, las dos
encendidas por defecto.

## 0.3.0 — 24/12/2026

Primera versión que se distribuye, para pruebas. Es la versión **genérica**: sirve para cualquier
sistema Visual FoxPro, no depende de ningún framework y solo lee fuentes `.prg`.

Todo lo que sigue se apoya en un índice de símbolos por capas con cache en disco, y en un parser
tolerante que lee los archivos como Windows-1252 y entiende las líneas lógicas con continuación `;`.

### Navegación

- **Outline** y **Ctrl+T** sobre todas las carpetas indexadas.
- **F12**, **Go to Declaration**, **Go to Type Definition** y **Ctrl+F12** (subclases y overrides),
  con la jerarquía resuelta entre archivos y carpetas.
- **Type Hierarchy**, **Shift+F12** (Find References), **Document Highlight** y **Call Hierarchy**.
- **Document Links**: `#INCLUDE`, `OF lib.prg`, `newobject(…, "lib")` y las rutas de archivo.
- **CodeLens** con las subclases de una clase y los overrides de un método.

### Lectura

- **Hover** con la firma, el docstring `NOTE` en Markdown, la jerarquía y la procedencia.
- **Inlay Hints**: el tipo deducido del lado izquierdo de una asignación y, opcional, el nombre del
  parámetro antes de cada argumento.
- **Semantic Tokens** (`/full`, `/range` y `/full/delta`): colorea solo lo que resuelve con certeza;
  un receptor de tipo desconocido se deja sin color.
- **Folding** y **Selection Range** por estructura del lenguaje, no por indentación: clase, métodos,
  `with`, `if`, `do case`, bucles, `try`, `text…endtext`, `#if` y los grupos de comentarios.

### Ayuda al escribir

- **Completion** de miembros tras un punto, de identificadores sin punto, de clases después de `AS`
  y de funciones nativas de VFP.
- **Signature Help** con la descripción de cada parámetro sacada del `NOTE`.
- **Plantillas** al escribir `define class`, `function`, `procedure` y `funcnote`, según dónde esté
  el cursor.
- **Snippets** `note`, `notes` y `funcnote`; al presionar Enter en una línea `NOTE` que termina en
  `;`, la siguiente sale ya indentada.

### Diagnósticos

- **D1**: bloque `NOTE` huérfano.
- **D2**: comentario cuya última línea termina en `;` y se come la declaración siguiente, con quick
  fix.
- **N0**–**N6**: las reglas de la convención de docstrings `NOTE`, configurables.
- **`argTypeMismatch`**: argumento cuyo tipo no coincide con el `AS` del parámetro. Sale como
  **información**, no como advertencia.
- **Quick fixes** de `NOTE`: poner categoría, completar `Parametros:` y generar el bloque entero
  desde la firma.

### Refactor

- **Rename (F2)** de variables locales y parámetros dentro de su método, y de métodos y propiedades
  en toda la familia: definición raíz, overrides, accesores `_Access`/`_Assign` y usos tipados.
  Los usos de receptor desconocido y los literales que son exactamente el nombre quedan **a
  confirmar** en la vista previa; las clases VCX y lo que un plugin declare de solo lectura no se
  tocan, y se avisa al terminar qué quedó sin cambiar.

### Configuración

19 opciones bajo `vfp.*`: raíces extra y consumidoras, exclusiones, límites del índice, categorías y
reglas del `NOTE`, inlay hints, CodeLens, semantic tokens, alcance de las referencias, severidad de
`argTypeMismatch`, aviso de extensiones en conflicto y trazas del servidor.

### Para quien escribe una extensión encima

El núcleo se usa como servidor LSP genérico y se especializa con un sistema de plugins: capas,
resolución de tipos y de literales, inferencia por asignación, completion, diagnósticos, hover,
CodeLens, estilo de plantillas, code actions y archivos de solo lectura.
