# Asistente VFP

Extensión de VS Code para Visual FoxPro (`.prg`): navegación semántica, ayuda contextual y **docstrings `NOTE`**.

Es la versión **genérica**: sirve para cualquier sistema VFP, no depende de ningún framework en particular, y solo lee fuentes `.prg`. El conocimiento de un framework concreto (productos, fábricas, símbolos externos, stubs, VCX) va en una extensión aparte, que reutiliza este núcleo a través de su API pública y su sistema de plugins.

## Funcionalidades

| | Qué hace |
|---|---|
| **Outline** (Document Symbols) | Clases, métodos, propiedades, `add object`, funciones y procedimientos sueltos. |
| **Ctrl+T** (Workspace Symbols) | Busca clases, funciones y métodos en todas las carpetas indexadas. |
| **F12** (Go to Definition) | Sobre `AS Clase`, `DEFINE CLASS … AS Padre`, `OF lib.prg` (abre el archivo), `createobject("X")` y `newobject("X", "lib.prg")`, `this.Metodo`, `thisform.X`, `dodefault()` (salta al método del padre), variables con `LOCAL x AS Clase` y bloques `WITH`. Si el tipo del receptor no se conoce, devuelve los candidatos por nombre (*resolución heurística*). |
| **Go to Type Definition** | Sobre una variable, propiedad o cadena `a.b.c`: abre la **clase** del tipo deducido (`LOCAL x AS Clase`, `this`, `thisform`, propiedades con tipo conocido). Si el tipo no se puede deducir, no devuelve nada (nunca cae en la búsqueda por nombre). |
| **Go to Declaration** | Dónde se declara el símbolo aunque tenga un tipo deducido: la variable `LOCAL loX`, la propiedad `oX = null`, el método. |
| **Ctrl+F12** (Go to Implementation) | Sobre una clase: sus subclases transitivas. Sobre un método: los overrides en las subclases. Incluye los repos configurados en `vfp.downstreamRoots`. |
| **Type Hierarchy** | Supertipos y subtipos nativos de VS Code. |
| **Hover** | Firma, docstring `NOTE` en Markdown, jerarquía, subclases y procedencia. Si un método no tiene `NOTE`, muestra el del ancestro más cercano ("Doc heredada de X") o, como respaldo, los comentarios `*` / `*!*` / `&&` de encima. |
| **Signature Help** | Al abrir `(` muestra los parámetros con la descripción del `NOTE`. El parámetro actual avanza con cada `,`, sin contar comas de strings, llamadas anidadas o subíndices, y funciona con llamadas partidas por `;`. |
| **Document Links** | Subraya y vuelve clicables las referencias a archivos: `#INCLUDE archivo.h` (primero el `.h` de al lado, después el que encuentra por nombre), `OF lib.prg` en `define class`, en `local … as` y en `newobject("X", "lib.prg")`, `SET PROCEDURE TO a, b ADDITIVE`, `SET CLASSLIB TO` y `DO archivo`. No linkea `DO FORM` (el `.scx` es binario) ni lo que no esté indexado; con varios archivos del mismo nombre abre el de la carpeta más prioritaria y lo dice en el tooltip. |
| **Completion** | Miembros después de un punto cuando se conoce el tipo del receptor (con la visibilidad que corresponde: `protected` solo dentro de la jerarquía, `hidden` solo en la propia clase), y al escribir una palabra suelta: locales y parámetros del método, miembros propios y heredados —que insertan `this.` o `.` dentro de un `WITH THIS`—, clases y tipos después de `AS` (completando el `OF lib.prg`), procedimientos del índice y funciones nativas de VFP. La documentación del ítem se arma recién al mirarlo. |
| **Plantillas al escribir** | `define class`, `function`, `procedure` y `funcnote` según dónde esté el cursor: dentro de una clase salen como método, con su indentación. Un plugin puede fijar el separador y la sangría de su framework. |
| **Overrides al escribir** | Dentro de una clase con ancestros, al escribir `function`, `procedure`, `protected` o `hidden` se ofrecen además, después de las plantillas, los **métodos heredados que todavía no se sobrescriben**: el padre directo primero y alfabéticos dentro de cada ancestro. Se insertan con la firma del padre tal cual —el `protected`, los nombres y los `AS` de los parámetros y el del retorno— y con el `dodefault()` ya armado con esos parámetros, como placeholder para borrarlo de una tecla. No se ofrecen los `hidden` del ancestro (no se pueden sobrescribir desde la hija) ni los accesores `_Access` / `_Assign`; un método que está en varios ancestros se ofrece una sola vez, el del más cercano. La documentación del ítem es el `NOTE` del padre y se arma recién al mirarlo. |
| **Argumentos de `dodefault()`** | Dentro de un `dodefault(` de un método sobrescrito, el primer ítem de la completion —preseleccionado— son los parámetros del método que se está escribiendo, **recortados a los que recibe el del padre**: pasar de más da error en tiempo de ejecución, y de menos es válido (los que faltan llegan como `.F.`). Solo en el primer argumento, y nada si alguno de los dos no recibe parámetros. La ayuda de parámetros sigue mostrando la firma del padre: las dos resuelven el mismo método. |
| **Shift+F12** (Find References) | Usos de una clase, un método, una propiedad, una variable o un procedimiento en todo el workspace, incluidos los literales de `createobject("X")`. Los usos de receptor desconocido van al final y se pueden sacar con `vfp.references.includeHeuristic`. |
| **Document Highlight** | Resalta el símbolo bajo el cursor en el archivo, distinguiendo lectura de escritura. Una local se resalta solo dentro de su método. |
| **Call Hierarchy** | Llamadas entrantes y salientes de un método o un procedimiento, con los `dodefault()` de los overrides. |
| **Inlay Hints** | El tipo deducido al final del lado izquierdo de una asignación (`loX‹: Clase› = …`) y, si se pide, el nombre del parámetro antes de cada argumento. |
| **CodeLens** | Sobre una clase, cuántas subclases tiene; sobre un método, cuántos overrides y a qué ancestro redefine. Al hacer clic, la lista se abre en un *peek*. |
| **Tipos deducidos** | Una variable o una propiedad sin `AS` toma la clase de lo último que se le asignó: `createobject()`, `newobject()` o una llamada con tipo de retorno. `this.oX = …` se busca en la clase y en sus ancestros, también dentro de un `WITH THIS`. |
| **Rename** (F2) | **Variables:** una local o un parámetro se renombra en todo su método — la declaración, la firma, los usos y los `m.nombre` — y no sale de ahí, así que una variable homónima de otro método queda intacta. **Métodos y propiedades:** se renombra la **familia completa** — la definición raíz, todos los overrides de las subclases y los usos con receptor de la jerarquía, en todos los archivos indexados —, porque cambiar solo la definición deja a los overrides redefiniendo un método que ya no existe, sin un error visible hasta que el programa corre. De una propiedad `oX` arrastra además sus `oX_Access` y `oX_Assign`, y los `.oX` de un `with this`. Van **a confirmar** en la vista previa, desmarcados, los usos cuyo receptor no se pudo tipar y los literales de texto cuyo contenido es exactamente el nombre (`pemstatus(loX, "Arrancar", 5)`); si el cliente no sabe mostrar cambios a confirmar, se omiten en lugar de aplicarse a ciegas. Nunca toca los comentarios, las clases VCX ni lo que un plugin declare de solo lectura: lo que queda sin cambiar se avisa al terminar, agrupado por motivo. Se rechaza, con el motivo, si el método usa macros (`&`), si el receptor es de tipo desconocido, si la definición raíz está en un archivo que no se puede editar, si el nombre nuevo no es un identificador válido o si ya existe en el método o en la familia. Las clases no se renombran: el nombre también viaja en literales. |
| **Folding** | Pliega por estructura del lenguaje, no por indentación: clase, métodos (también los que no cierran con `endfunc`), `with`, `if` / `else`, `do case` con un tramo por `case`, `for` / `scan` / `do while`, `try` / `catch`, `text…endtext`, `#if…#endif` y los grupos de comentarios, incluido el bloque `NOTE` con sus continuaciones `;`. Un `endif` escrito en un string, en un comentario o dentro de un `TEXT` no cierra nada. Los archivos que el índice no parsea enteros siguen plegando por indentación. |
| **Selection Range** (Shift+Alt+→) | Expande la selección por pasos: palabra → cadena `a.b.c` o grupo entre paréntesis → sentencia (la línea lógica, con sus continuaciones `;`) → cada bloque que la contiene → método → clase → archivo. |
| **Semantic Tokens** | Colorea por significado encima de la gramática: clases, métodos, propiedades, variables, parámetros, procedimientos y constantes `#define`. Marca `declaration` en la definición y `deprecated` en lo que tenga `NOTE` `[Obsoleto]`. `_screen` y las globales con tipo conocido van como `defaultLibrary`. **Solo colorea lo que resuelve con certeza:** un miembro de receptor desconocido se deja sin color, porque un color afirma algo. Responde `/full`, `/range` (lo visible) y `/full/delta`. No colorea los archivos que el índice no parsea enteros (más grandes que `vfp.index.maxFileSizeKB` o que coincidan con `vfp.index.headersOnly`): ahí no tiene los símbolos, y queda el color de la gramática. |
| **Diagnósticos** | Diecinueve reglas con código propio: sintaxis (**D2**, **M1**, **S1**), convención `NOTE` (**D1**, **N0**–**N7**), tipos (**T1**, **T2**), herencia (**A1**), variables (**L1**, **L2**) y estilo (**S138**, **S134**). Cada una tiene severidad, categoría y quick fix propios: ver [Reglas de diagnóstico](#reglas-de-diagnóstico). Se calculan en los archivos abiertos y, a pedido, en todo el workspace: ver [Analizar el workspace](#analizar-el-workspace). |
| **Tipo de los argumentos** | `argTypeMismatch` avisa, **como información** (no como advertencia: son muchos y casi ninguno rompe algo hoy), cuando un argumento no coincide con el `AS` del parámetro: *"Tipo incorrecto: se esperaba Character y se recibió Numeric"*. Solo con tipos inequívocos (literales `"…"`, `'…'`, `[…]`, números, `.T.`/`.F.`, fechas `{^…}`, y variables o parámetros con `AS`) y llamadas resueltas sin heurística. Los numéricos son compatibles entre sí, `Date` con `DateTime` y `Character` con `String`/`Memo`/`Varchar`. `.NULL.` y los parámetros sin `AS` o `Variant` aceptan cualquier cosa; un parámetro de clase acepta cualquier objeto; un `AS` con un tipo desconocido no se valida. |
| **`dodefault()` con argumentos de más** | **A1**, advertencia: un `dodefault( a, b, c )` que le pasa al método del padre más argumentos que los que recibe. Pasar de más da error en tiempo de ejecución; de menos es válido, porque los que faltan llegan como `.F.`. No avisa si el padre no se resuelve o se resuelve por heurística, ni si algún argumento usa una macro (`&`). Se apaga con `vfp.diagnostics.dodefaultArguments`. |
| **Tipo en una asignación** | **T2**, información: `lcTexto = 5` cuando `lcTexto` se declaró `as Character`. Se compara igual que en `T1` —los numéricos entre sí, `Date` con `DateTime`, `Character` con `String`/`Memo`/`Varchar`, `.NULL.` y los tipos que no se conocen no avisan— y el lado derecho tiene que tener un tipo inequívoco: un literal, otra variable con `AS` o **una sola** llamada a un método o función con `AS` de retorno, resuelta sin heurística. No se miran las propiedades (`this.x = …`: su tipo se deduce, no se declara), los elementos de un arreglo (`laX[1] = …`), las expresiones (`lnTotal = lnTotal + 1`) ni las líneas con macro (`&`). Va en el mismo recorrido que `T1` y `A1`, así que no cuesta una pasada más. |
| **Método muy largo** | **S138**, información: un método con más de **100 líneas de código**. Se cuentan las líneas de la declaración al cierre salteando las vacías, los comentarios y lo que hay dentro de un `TEXT…ENDTEXT`: un método no es largo por estar documentado. El umbral se configura por regla —`"vfp.diagnostics.rules": { "S138": { "max": 150 } }`— y el mensaje dice el largo medido y el máximo, para poder decidir sin abrir el archivo. El aviso va sobre el nombre del método. No se miran los archivos que nadie edita a mano. |
| **Condicionales muy anidadas** | **S134**, información: un `if` o un `do case` que abre el nivel **5** de condicionales dentro de un mismo método. Se cuentan solo los condicionales: los `for`, los `scan`, los `do while` y los `try` no suman, porque anidar un `if` dentro de un bucle es lo normal. El aviso va una sola vez por método, sobre la palabra clave del primer nivel de más, y dice qué nivel abre y cuál es el máximo. El umbral se configura por regla —`"vfp.diagnostics.rules": { "S134": { "max": 3 } }`—. No se miran los archivos que nadie edita a mano. |
| **Variable no declarada** | **L1**, información: un método que asigna a una variable que no declaró. En VFP eso no es un error —la variable se crea como `PRIVATE` y vive hasta que el método termina—, y por eso un nombre mal escrito no falla: crea otra variable. Se miran las asignaciones (`lcX = …`, `store … to lcX, lnY`, `for lnI = …`), solo dentro de métodos y procedimientos, y solo los nombres con la convención de VFP: alcance `l` (local) o `t` (parámetro) + letra de tipo + un corte en mayúscula, `_`, dígito o fin (`lcTexto`, `tnValor`, `laLista`; `total` y `theValue` no). No avisa por un miembro (`this.x`, `.x`, `obj.x`), en una línea con macro (`&`), ni en un archivo que nadie edita a mano (una clase VCX, uno leído solo por encabezados, o lo que un plugin marque como generado). Avisa una vez por nombre y método; el quick fix **Declarar `x` como local** agrega el nombre al `local` que ya haya, o escribe la línea después de `lparameters`. Se apaga con `vfp.diagnostics.undeclaredVariables`. |
| **Cómo se escriben los mensajes** | Todos siguen la misma forma: **`<Problema>: <detalle>.`** El problema es una etiqueta corta (*"Tipo incorrecto"*, *"Variable no declarada"*), el detalle es una sola oración terminada en punto, los símbolos se nombran `Clase.Metodo` y los literales van entre comillas. El código no se repite en el texto: el editor ya lo muestra aparte. Un test lo verifica sobre todos los mensajes, así que una regla nueva no puede salirse del formato. |
| **Quick fixes de `NOTE`** | Poner una de las categorías configuradas, agregar a `Parametros:` los que faltan (respetando los `;` y la indentación del bloque) y generar el `NOTE` completo desde la firma. |
| **Snippets** | `note`, `notes`, `funcnote`. Además, al presionar Enter en una línea `NOTE` que termina en `;`, la línea nueva sale con la sangría de la continuación (dos tabs), como la escriben los snippets. |

## Docstrings `NOTE`

`NOTE` es el comando de comentario de VFP. La convención es usar un bloque `NOTE` antes de la declaración que documenta:

```foxpro
*-----------------------------------------------------------------------------------------
NOTE	[Generacion] Devuelve las opciones del combo listas para asignar a RowSource. ;
		Lo llama el formulario generado (ver DespuesDeSerializar). ;
		Parametros: ;
			tcEntidad - Entidad del combo (con o sin el prefijo ADT_). ;
			tcAtributo - Atributo de la entidad. ;
		Retorna: String - etiqueta,valor,... sin coma final; "" si la clave no tiene definicion.
function ObtenerLista( tcEntidad as String, tcAtributo as String ) as String
```

- **Primera línea:** `[Categoría]` opcional y un resumen. `[Obsoleto]` se muestra tachado.
- **Detalle:** las líneas siguientes, hasta la primera sección.
- **Secciones:** `Parametros:` / `Parámetros:` (`nombre - texto`), `Retorna:` (`Tipo - texto`) y `Ejemplo:`.
- **Asociación:** el bloque documenta la primera declaración que lo sigue (`function`, `procedure`, `define class` o una propiedad). Entre medio solo puede haber líneas en blanco, separadores `*---` o etiquetas `*-- @tag`.
- ⚠️ Todas las líneas menos la última terminan en `;`. Si la última también termina en `;`, VFP toma la línea siguiente como parte del comentario y **la función desaparece**. La extensión lo marca como error (D2).

### Reglas

La extensión valida la convención con las reglas **N0** a **N6**, que están descriptas junto con las demás
en [Reglas de diagnóstico](#reglas-de-diagnóstico). Con la configuración por defecto **no exige nada** más
que ASCII: cada equipo decide cuánto pedir.

## Reglas de diagnóstico

Cada aviso lleva un código propio y estable. El código es un link: lleva a su fila de esta tabla. Todas las
reglas están en un registro único ([`rules.ts`](https://github.com/IronJohnJR/Asistente-core/blob/main/src/features/rules.ts), en Asistente-core), que es de donde salen la severidad, la
categoría y el link; una distribución que use el núcleo como librería puede sumar las suyas por el gancho
`registerRules(rules)` del plugin.

Además del código, cada regla declara —con el vocabulario de Sonar, para poder exportar los avisos a una
herramienta de calidad— un **tipo** (`bug`, `codeSmell` o `vulnerability`), uno o más **impactos**
(`reliability`, `maintainability` o `security`, con nivel) y un **costo de remediación** en minutos.

Los tres campos son obligatorios: una regla sin ellos no se registra, y un test compara el registro con el
esquema de `vfp.diagnostics.rules` del `package.json` y con esta tabla —códigos, alias, títulos,
severidades y anclas—, así que una regla nueva no puede quedar sin documentar.

| Código | Regla | Severidad | Categoría | Qué detecta | Quick fix |
|---|---|---|---|---|---|
| <a id="d1"></a>**D1** | `NOTE` huérfano | warning | note | Un bloque `NOTE` que no documenta ninguna declaración: entre el bloque y la declaración hay algo que no es una línea en blanco, un separador `*---` ni una etiqueta `*-- @tag`. | — |
| <a id="d2"></a>**D2** | Comentario terminado en `;` | **error** | sintaxis | La última línea de un comentario termina en `;`, así que VFP se come la declaración siguiente y **la función desaparece**. | Quitar el `;` final |
| <a id="n0"></a>**N0** | Declaración marcada `[Obsoleto]` | hint | note | El `NOTE` empieza con `[Obsoleto]`: la declaración y sus usos se muestran tachados. | — |
| <a id="n1"></a>**N1** | `NOTE` sin categoría válida | warning | note | El `NOTE` no empieza con una de las categorías de `vfp.note.categories`, o no tiene categoría. Apagada por defecto (la lista viene vacía). | Usar una de las categorías configuradas |
| <a id="n2"></a>**N2** | `Parametros:` no coincide con la firma | warning | note | Hay parámetros de la firma sin documentar, o documentados y ausentes de la firma. | Agregar los que faltan a `Parametros:` |
| <a id="n3"></a>**N3** | `Retorna:` incoherente con el tipo de retorno | information | note | Falta `Retorna:` en un método con tipo de retorno, o sobra en uno declarado `as Void`. | — |
| <a id="n4"></a>**N4** | `NOTE` dentro del cuerpo | warning | note | Un `NOTE` en medio del cuerpo de una función: `NOTE` se reserva para documentar declaraciones. | — |
| <a id="n5"></a>**N5** | Caracteres fuera de ASCII en el `NOTE` | information | note | Tildes, eñes o comillas tipográficas en el bloque. Se apaga con `vfp.note.checkAscii`. | — |
| <a id="n6"></a>**N6** | Método público de una clase base sin `NOTE` | information | note | Un método público de una clase con descendientes no tiene `NOTE`. Apagada por defecto (`vfp.note.requireOnPublicMethods`). | Generar el `NOTE` desde la firma |
| <a id="n7"></a>**N7** | Uso de algo marcado `[Obsoleto]` | hint | note | Una llamada o un acceso a algo cuyo `NOTE` empieza con `[Obsoleto]`, resuelto sin heurística. Sale **tachado** en el editor, no en el panel de problemas: `N0` marca la declaración, esta marca cada lugar donde hay que cambiar algo. | — |
| <a id="t1"></a>**T1** | Tipo de argumento distinto del `AS` del parámetro | information | tipos | Un argumento de tipo inequívoco que no coincide con el `AS` del parámetro, en una llamada resuelta sin heurística. Información y no advertencia: son muchos y casi ninguno rompe algo hoy. | — |
| <a id="t2"></a>**T2** | Tipo asignado distinto del `AS` de la variable | information | tipos | `lcTexto = 5`: lo asignado a una variable declarada con `AS` es de otra familia de tipos. Vale como tipo un literal, otra variable con `AS` o una sola llamada con `AS` de retorno resuelta sin heurística; una expresión más grande no se analiza. | — |
| <a id="m1"></a>**M1** | Método llamado sin `this` | warning | sintaxis | Dentro de una clase, `Metodo( … )` cuando `Metodo` es de la clase o de un ancestro: VFP busca una función suelta con ese nombre y falla al ejecutar la línea. No avisa si el nombre también es una función nativa, un procedimiento o un `.prg` del índice, una función de DLL declarada en el archivo, o una variable del método. | Agregar `this.` |
| <a id="a1"></a>**A1** | Más argumentos que parámetros en `dodefault()` | warning | herencia | Un `dodefault( a, b, c )` que le pasa al método del padre más argumentos de los que recibe: eso da error en tiempo de ejecución. Se apaga con `vfp.diagnostics.dodefaultArguments`. | — |
| <a id="l2"></a>**L2** | Variable local sin usar | hint | variables | Una variable de un `local` que el método nunca usa. Sale **atenuada**. No se miran los parámetros —la firma puede venir de un override— ni los métodos con macros (`&`, `evaluate()`), donde el nombre se arma en tiempo de ejecución. | Quitar la variable del `local` |
| <a id="s138"></a>**S138** | Método más largo que el máximo configurado | information | estilo | Un método con más de **100 líneas de código** —sin blancos, sin comentarios y sin bloques `TEXT`—: no entra en una pantalla y casi siempre hace varias cosas. El umbral es de la regla: `"S138": { "max": 150 }`. El mensaje dice el largo medido y el máximo. No se miran los archivos que nadie edita a mano. | — |
| <a id="s134"></a>**S134** | Condicionales anidados más profundo que el máximo configurado | information | estilo | Un `if` o un `do case` que abre el nivel **5** dentro de un método: cada nivel es una condición más que hay que tener en la cabeza para leer el código. Solo cuentan los condicionales; los bucles y los `try` no. Avisa una vez por método, sobre el primer nivel de más. El umbral es de la regla: `"S134": { "max": 3 }`. No se miran los archivos que nadie edita a mano. | — |
| <a id="s1"></a>**S1** | Supresión sin código | information | sintaxis | Un comentario `vfp-disable…` que no nombra ninguna regla: no suprime nada. Ver [Supresión en el código](#supresión-en-el-código). | — |
| <a id="l1"></a>**L1** | Variable no declarada | information | variables | Un método que asigna a una variable con convención de VFP (`lcTexto`, `tnValor`) que no declaró. Se apaga con `vfp.diagnostics.undeclaredVariables`. | Declarar la variable como `local` |

El detalle de cada una —qué mira, qué no mira y por qué— está en [Funcionalidades](#funcionalidades).

## Configuración

| Clave | Por defecto | Para qué |
|---|---|---|
| `vfp.extraRoots` | `[]` | Carpetas adicionales con fuentes (repos hermanos). Relativas a la primera carpeta del workspace. |
| `vfp.downstreamRoots` | `[]` | Repos que consumen este código: solo para implementaciones y jerarquía. |
| `vfp.exclude` | `node_modules`, `.git`, `bin`, `obj` | Globs que no se indexan. |
| `vfp.index.headersOnly` | `["**/*Generated*/**"]` | Archivos que se indexan solo por `define class` / `function` / `procedure` (código generado voluminoso). |
| `vfp.index.maxFileSizeKB` | `512` | Más grandes que esto: solo encabezados. |
| `vfp.docstring.fallbackComments` | `true` | Usar comentarios clásicos cuando no hay `NOTE`. |
| `vfp.features.documentSymbols` | `true` | Apagarlo si otra extensión ya da el Outline y se ve duplicado. |
| `vfp.conflictingExtensions` | `[]` | Ids de extensiones que compiten con esta. Si alguna está instalada, se avisa al activar. |
| `vfp.semanticTokens.enabled` | `true` | Colorear por significado. VS Code necesita además `editor.semanticHighlighting.enabled`. |
| `vfp.references.includeHeuristic` | `true` | Incluir en Find References los usos de receptor desconocido, al final. |
| `vfp.inlayHints.types` | `true` | Tipo deducido al final del lado izquierdo de una asignación. |
| `vfp.inlayHints.parameterNames` | `false` | Nombre del parámetro antes de cada argumento. |
| `vfp.codeLens.enabled` | `true` | Subclases y overrides sobre la declaración. |
| `vfp.diagnostics.rules` | `{}` | **Severidad de cada regla, por código.** Ver [Severidad por regla](#severidad-por-regla). |
| `vfp.diagnostics.argumentTypes` | `true` | *Obsoleta:* `{ "T1": "off" }`. |
| `vfp.diagnostics.dodefaultArguments` | `true` | *Obsoleta:* `{ "A1": "off" }`. |
| `vfp.diagnostics.undeclaredVariables` | `true` | *Obsoleta:* `{ "L1": "off" }`. |
| `vfp.note.categories` | `[]` | Categorías válidas del `NOTE`. También son las que ofrece la plantilla `funcnote`. |
| `vfp.note.requireCategory` | `false` | *Obsoleta:* `{ "N1": "warning" }`. |
| `vfp.note.checkAscii` | `true` | *Obsoleta:* `{ "N5": "off" }`. |
| `vfp.note.requireOnPublicMethods` | `false` | *Obsoleta:* `{ "N6": "information" }`. |
| `vfp.trace.server` | `"off"` | Traza del protocolo LSP en el panel de salida (para diagnosticar problemas). |

El núcleo también lee la clave `trace` de su sección de configuración (`"timing"` registra en el canal del servidor, con el prefijo `[timing]`, cuánto tardó cada request, cada recálculo de diagnósticos y el indexado). Esta extensión no la declara todavía, porque `vfp.trace` ya está ocupada por `vfp.trace.server`; la declara la extensión que lo especializa, bajo su propia sección de configuración.

### Supresión en el código

Un comentario calla una regla donde el aviso no corresponde, sin apagarla en todo el workspace:

```foxpro
* vfp-disable-next-line T1
this.Metodo( lnValor )

lnTotal = 0                        && vfp-disable-line L1

* vfp-disable T1                   && desde acá
loX = this.Resolver( lcClave )
* vfp-enable T1                    && hasta acá
```

- **`disable-next-line`** calla la línea siguiente; **`disable-line`**, la línea donde está escrito;
  **`disable`** abre un tramo que corta un **`enable`** del mismo código, o el final del archivo.
- Los códigos van separados por coma o por espacio, y no distinguen mayúsculas. Un alias vale igual
  que el código (`argTypeMismatch` calla `T1`).
- **Hay que nombrar la regla.** No existe la supresión «de todo»: callar lo que todavía no existe es la
  forma más fácil de que una regla nueva nazca ya ignorada. Una directiva sin códigos no suprime nada y
  se avisa con [`S1`](#s1).
- **`D2` no se puede suprimir.** Es un error de compilación: el comentario se come la declaración
  siguiente y la función desaparece. Callarlo no lo arregla.
- Solo cuentan los comentarios de verdad: un `vfp-disable` dentro de un string o de un
  `TEXT…ENDTEXT` es texto.
- Cada aviso suprimible ofrece el quick fix **Suprimir `X` en esta línea**, que escribe la directiva
  arriba con la misma indentación —o le suma el código a la que ya esté.

Una distribución que use el núcleo puede declarar su propio prefijo además de `vfp-`.

### Severidad por regla

`vfp.diagnostics.rules` decide, por código, con qué severidad se publica cada regla —o si no se publica.
Es un objeto: la clave es el código de la regla (o uno de sus alias) y el valor, una severidad.

```jsonc
"vfp.diagnostics.rules": {
  "T1": "warning",   // subir: los tipos de argumento pasan a advertencia
  "N5": "off",       // apagar: no avisar por los acentos del NOTE
  "N1": "warning"    // encender: exigir la categoría del NOTE
}
```

Los valores son `off`, `hint`, `information`, `warning` y `error`. Lo que no se nombra usa la severidad
por defecto de la regla, que está en la columna «Severidad» de
[Reglas de diagnóstico](#reglas-de-diagnóstico). Un código que no existe se ignora y queda anotado en el
panel de salida del servidor. El editor autocompleta los códigos: salen del mismo registro de reglas.

El valor también puede ser un objeto, para las reglas que tengan opciones propias además de la severidad:

```jsonc
"vfp.diagnostics.rules": { "T1": { "severity": "warning" } }
```

**Las claves viejas siguen valiendo**, marcadas como obsoletas: un `vfp.note.checkAscii` en `false`
equivale a `{ "N5": "off" }`. Si una regla aparece en las dos, **gana `rules`**. Se quitan en la versión
siguiente.

**Para un equipo:** conviene escribir `rules` en el `.code-workspace` o en `.vscode/settings.json`
versionados, y no en la configuración de cada uno, para que todos vean los mismos avisos.

Comando: **Asistente VFP: Reindexar workspace**.

Los `.prg` se leen siempre como **Windows-1252**. El índice se guarda en una cache en el storage del workspace (carpeta `index-cache`, partida en 32 archivos; cada `.prg` se valida por fecha y tamaño). La primera indexación de un repo grande tarda decenas de segundos; las siguientes leen la cache y solo reparsean los archivos que cambiaron (en un workspace de ~17.000 archivos, pocos segundos). Si la cache no se puede guardar, el error queda en el panel de salida del servidor.

### Analizar el workspace

Los diagnósticos se calculan en los archivos **abiertos**: un problema en un archivo que nadie abrió no
aparece en el panel. El análisis a pedido los calcula para todo el proyecto **sin abrir los archivos**,
con las mismas reglas, severidades y supresiones que en el editor.

Comando: **Asistente VFP: Analizar workspace**, y **Asistente VFP: Limpiar diagnósticos del workspace**
para borrar lo que publicó.

- **Qué entra:** los `.prg` de las carpetas indexadas como **fuente**. Quedan afuera los repos
  consumidores (`vfp.downstreamRoots`), las clases VCX, los archivos leídos solo por encabezados y todo
  lo que un plugin marque de solo lectura (generados, mocks, stubs). Lo que no se pudo leer se cuenta
  aparte, como *salteado*.
- **Progreso cancelable:** el cliente muestra el avance en archivos y puede cortarlo; lo ya publicado
  queda, el resto no se analiza.
- **Archivos abiertos:** los maneja el recálculo en vivo, así que el análisis no los vuelve a publicar.
  Al **cerrar** uno, recupera lo que dijo el análisis en lugar de quedar en blanco.
- **Reindexar** borra lo publicado: los símbolos cambian y los avisos con ellos.
- **Rendimiento:** es trabajo a pedido, fuera del presupuesto de lo que pasa al escribir. Toma del orden
  de **15 ms por archivo**; la duración total queda en el panel de salida con `vfp.trace: "timing"`
  (`[timing] analyze …`) y también la devuelve el comando.

Para una distribución: las requests son `<prefijo>/analyze` —acepta `{ workDoneToken }` y el token de
cancelación de LSP, y devuelve `{ files, diagnostics, skipped, ms, cancelled }`— y
`<prefijo>/clearDiagnostics`, que devuelve `{ files }`.

## Convivencia

- Otra extensión que registre el lenguaje `foxpro` puede duplicar el Outline: apagar `vfp.features.documentSymbols`.
- Los semantic tokens se pintan **encima** de la gramática TextMate, que sigue funcionando sola: si se apagan, el color vuelve a ser el de la gramática.
- Una extensión que tome F12 choca con Go to Definition.
- Otra extensión que autocomplete `.prg` duplica los ítems: conviene dejar una sola.
- Una extensión construida sobre este núcleo ya incluye todo lo de esta: no conviene instalar las dos a la vez.
- Para que se avise al activar, declarar los ids de esas extensiones en `vfp.conflictingExtensions`.

## Roadmap

En orden, lo que sigue:

- **Variables no declaradas:** avisar cuando se usa una variable que no está en ningún `LOCAL`, `LPARAMETERS`
  ni `PRIVATE` del método.
- **Chequeo de tipos al asignar:** la misma comparación que ya hace `argTypeMismatch` con los argumentos,
  aplicada a `loX = …` cuando `loX` se declaró con `AS`.
- **Overrides al escribir `function`** dentro de una subclase: ofrecer los métodos del padre con su firma.

## Autoría y licencia

Diseñado y desarrollado por **Juan Rossano** ([IronJohnJR](https://github.com/IronJohnJR)), desde noviembre de 2026.
Incluye la convención de docstrings `NOTE` para Visual FoxPro, propuesta en este proyecto.

Copyright (c) 2026 Juan Rossano. Publicado bajo [Mozilla Public License 2.0](LICENSE): se puede usar e
integrar en software propietario, y las modificaciones a los archivos de este proyecto se publican bajo la
misma licencia, conservando la autoría.

Como titular único, el autor licencia además este núcleo bajo otros términos para las extensiones que lo
especializan. Por eso las contribuciones de terceros solo se aceptan con cesión expresa de derechos.
