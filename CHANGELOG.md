# Changelog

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
