<p align="center">
  <img src="assets/glossa.png" width="72" height="72" alt="">
</p>
<h1 align="center">Glossa — Lector EPUB y PDF de código abierto</h1>
<p align="center"><strong>Traduce pasajes con IA y haz preguntas sobre tus libros. Las citas te llevan al texto original.</strong></p>
<p align="center">Usa Qwen4 en local con Unsloth Studio en un PC con Windows o un Mac con hardware compatible.</p>
<p align="center">Lee sin conexión en tu ordenador, Android o Chrome. En la aplicación de escritorio puedes convertir un PDF escaneado a EPUB con OCR local y repasar capítulos con repetición espaciada.</p>
<p align="center">
  <a href="#instalar-glossa"><strong>Instalar Glossa</strong></a>
  &nbsp; · &nbsp; <a href="#probar-la-demo">Probar la demo</a>
  &nbsp; · &nbsp; <a href="#por-qué-sigue-alicia-al-conejo-blanco">Glossa en acción</a>
  &nbsp; · &nbsp; <a href="#configurar-la-ia">Configurar la IA</a>
</p>
<p align="center" dir="ltr">
  <a href="README.md" lang="en">English</a> · <a href="README.zh-CN.md" lang="zh-CN">简体中文</a> · <a href="README.zh-TW.md" lang="zh-TW">繁體中文</a> · <a href="README.ja.md" lang="ja">日本語</a> · <a href="README.ko.md" lang="ko">한국어</a> · <a href="README.ar.md" lang="ar" dir="rtl">العربية</a> · <strong lang="es">Español</strong> · <a href="README.pt-BR.md" lang="pt-BR">Português do Brasil</a>
</p>

## ¿Por qué sigue Alicia al Conejo Blanco?

[![Glossa de escritorio con el inicio de Alicia en el país de las maravillas y una respuesta de ejemplo con enlace al original](assets/demo-reader.webp)](assets/demo-reader.webp)

La respuesta aparece junto al libro. En la app de escritorio, abre la cita para ir al pasaje del reloj de bolsillo del Conejo Blanco en el primer capítulo. La captura muestra una respuesta de ejemplo.

### Qué hace Glossa con tus libros

- **Encuentra el pasaje que respalda la respuesta.** Pregunta «¿Dónde explica el autor esta idea?». Glossa busca fragmentos relevantes y puede avisarte cuando faltan citas o el respaldo es débil. Abre la fuente para volver al texto.
- **Compara libros con tus notas a mano.** En el escritorio, abre el asistente desde la biblioteca y pregunta «¿Cómo definen estos dos libros el mismo concepto?». Puede buscar en pasajes indexados, subrayados, notas y páginas de conocimiento. En el lector, haz una pregunta sobre un pasaje, un capítulo o el libro abierto.
- **Traduce en la página que estás leyendo.** Selecciona un fragmento o traduce un capítulo desde la barra del lector. Puedes consultar el original, volver a abrir traducciones guardadas en el dispositivo y usar un glosario compartido para mantener los términos coherentes.
- **Convierte un PDF escaneado a EPUB con OCR local.** En el escritorio, compara el texto reconocido con la página original y expórtalo como EPUB, Markdown o PDF con texto reajustable.
- **Convierte un capítulo en una sesión de estudio.** En el escritorio, organiza notas enlazadas a fuentes y mapas conceptuales, genera preguntas, recibe comentarios sobre tu propia explicación y planifica repasos espaciados con FSRS.

[![Glossa muestra un capítulo de Alicia en el país de las maravillas en inglés con traducción al tailandés debajo de los párrafos](assets/demo-ai-translation.webp)](assets/demo-ai-translation.webp)

Un capítulo de *Alicia en el país de las maravillas* en la interfaz de escritorio de la demo del navegador. La traducción al tailandés es simulada.

[![Cuestionario de un capítulo en Glossa para escritorio con la explicación de la respuesta y un enlace al pasaje original](assets/demo-ai-quiz.webp)](assets/demo-ai-quiz.webp)

Ejemplo de cuestionario con la interfaz en chino simplificado. Al enviar una respuesta, puedes leer la explicación y abrir el pasaje que la respalda.

## Instalar Glossa

Instala la aplicación de escritorio con un comando en la terminal, sin clonar el repositorio. En Windows, usa Git Bash.

```bash
glossa_install=$(curl -fsSL https://raw.githubusercontent.com/andyxai/glossa/main/install.sh) && bash -c "$glossa_install"
```

El script descarga el instalador correspondiente a la versión fija `v0.2.0-rc.1`, verifica su suma SHA-256 y lo instala sin necesidad de Node.js ni Rust. Funciona en macOS con Apple Silicon o Intel (`~/Applications/Glossa.app`), Windows x64 (NSIS para el usuario actual) y Debian o Ubuntu en x64 o ARM64 (APT puede pedir permisos con `sudo`).

Esta versión candidata incluye paquetes de macOS sin notarizar y un instalador de Windows sin firmar. El APK de Android y el ZIP de Chrome se pueden descargar manualmente. [Glossa v0.2.0-rc.1](https://github.com/andyxai/glossa/releases/tag/v0.2.0-rc.1) · [Todas las versiones](https://github.com/andyxai/glossa/releases)

Si ya clonaste el repositorio, puedes instalar la versión publicada con `bash ./install.sh` desde su carpeta raíz. Para compilar e instalar el código de tu copia local, ejecuta allí `bash ./install.sh --source`. Necesitas Node.js 24+, Rust estable y las dependencias de Tauri para tu sistema. [Guía de desarrollo (en chino)](https://github.com/andyxai/glossa/blob/main/docs/DEVELOPMENT.md)

## Probar la demo

Con **Node.js 24 o posterior** y **Python 3**, ejecuta estos comandos en la terminal.

```bash
git clone https://github.com/andyxai/glossa.git
cd glossa
npm ci
npm run demo
```

Abre <http://127.0.0.1:4173>. La vista previa usa libros de muestra y un backend simulado. Explora la navegación, la selección de texto y los controles de traducción sin cuenta ni clave de API.

## Configurar la IA

Abre **Configuración → IA y modelos**, también accesible desde el botón junto al cuadro del asistente. Elige una opción para empezar.

1. **API de LLM en línea · escritorio y Android.** Añade un proveedor y elige un preajuste como Anthropic o Gemini, o indica el tipo de API y la Base URL de un servicio compatible con OpenAI. Introduce el ID del modelo y la clave API. Selecciona el proveedor añadido como predeterminado del asistente y guarda los ajustes de IA.
2. **Modelo local · Unsloth Studio u Ollama.** En un PC con Windows x64 o un Mac con Apple Silicon, abre Unsloth Studio y carga una variante cuantizada de `Qwen4-35B-A3B` compatible con tu equipo y la memoria disponible. En Glossa, abre **Configuración → IA y modelos → Modelos locales**, pulsa **Configurar Unsloth**, introduce el ID exacto del modelo cargado y pulsa **Añadir**. Pega la clave de API de Studio en la ficha del nuevo proveedor y pulsa **Guardar la clave**. Luego pulsa **Establecer como predeterminado** y **Guardar configuración de IA**. En **Modelos locales** también puedes descargar o conectar un modelo de Ollama. Activa **Desactivar llamadas de IA en línea** para usar solo modelos locales. [Guía de Unsloth para ejecutar Qwen4 (en inglés)](https://unsloth.ai/docs/models/qwen4)
3. **CLI · escritorio.** Instala e inicia sesión en Codex, Claude Code, Qwen Code o Qoder desde la terminal. Vuelve a detectar las herramientas CLI en la configuración o elige el ejecutable. Selecciona un pasaje, elige la CLI como fuente del turno y revisa la vista previa. Glossa le entrega la pregunta y el pasaje cuyo envío aprobaste. La CLI usa su propia cuenta y servicio en línea para la inferencia.

[![Ajustes de IA en escritorio con fuentes predeterminadas por tarea y una CLI de Codex detectada](assets/demo-ai-setup.webp)](assets/demo-ai-setup.webp)

**Pruébalo en un libro.** Pregunta al asistente, selecciona texto para traducir o extraer ideas clave, o traduce un capítulo desde la barra de lectura. En el escritorio, conserva el servicio de IA predeterminado para buscar en todo un libro o en la biblioteca. Para trabajar un pasaje con una CLI o un proveedor en línea concreto, selecciónalo y cambia la fuente del turno. Puedes guardar distintos valores por tarea, como el servicio predeterminado para la biblioteca, Ollama para traducir y Codex para los puntos clave.

## Leer en otros idiomas

Puedes mantener la interfaz en español, traducir un EPUB en tailandés al español y elegir otro idioma de destino para otro libro. En **Idioma y traducción**, elige un idioma de destino por defecto o uno para el libro abierto. El idioma de las respuestas del asistente se configura por separado.

El selector de traducción incluye tailandés, francés y ruso, además de los idiomas de la interfaz. La calidad y la disponibilidad de una traducción dependen del modelo configurado. En las aplicaciones nativas puedes consultar sin conexión WordNet para el inglés y CC-CEDICT para chino–inglés cuando sus datos están instalados.

<p align="center" dir="ltr">
  <a href="assets/demo-japanese.webp"><img src="assets/demo-japanese.webp" width="49%" alt="EPUB japonés en escritura vertical con guías de pronunciación en la extensión de Glossa para Chrome"></a>
  <a href="assets/demo-library.webp"><img src="assets/demo-library.webp" width="49%" alt="Biblioteca de Glossa para Chrome con tres EPUB en inglés, japonés y español"></a>
</p>

En los EPUB compatibles, el lector respeta la orientación del original, como la escritura vertical japonesa o el árabe de derecha a izquierda. Las capturas de Glossa para Chrome muestran un libro japonés con guías de pronunciación y una biblioteca en tres idiomas.

**Libros de muestra** · [Alicia en el país de las maravillas](https://www.gutenberg.org/ebooks/11) · [Tren nocturno de la Vía Láctea](https://www.aozora.gr.jp/cards/000081/card456.html) · [Don Quijote](https://www.gutenberg.org/ebooks/2000) · [Ilustración del Conejo Blanco de John Tenniel](https://commons.wikimedia.org/wiki/File:Alice-white-rabbit.jpg)

## Funciones por plataforma

| Función | Escritorio | Android | Extensión de Chrome |
| --- | --- | --- | --- |
| Importación y lectura sin conexión | EPUB, PDF, TXT, Markdown, HTML, DOCX y formatos compatibles de libros y cómics | EPUB, PDF y otros formatos locales compatibles | EPUB y PDF |
| Herramientas de lectura | Búsqueda en carpetas, marcadores, subrayados, notas y progreso | Búsqueda en carpetas, marcadores, subrayados, notas y progreso | Índice, marcadores y progreso |
| Diccionarios sin conexión | WordNet y CC-CEDICT en los paquetes estándar | WordNet y CC-CEDICT en los paquetes estándar | — |
| Traducción y preguntas sobre el libro | Servicios en línea configurados, modelos locales o herramientas de línea de comandos compatibles | Servicios en línea configurados | — |
| OCR local para libros escaneados | Revisión y exportación a EPUB, Markdown o PDF con texto reajustable | — | — |
| Herramientas de estudio | Notas de capítulos, páginas de conocimiento, grafo de conceptos, ejercicios, práctica al estilo Feynman y repasos con FSRS | — | — |

La interfaz está disponible en ocho idiomas. Por defecto sigue el idioma del dispositivo o del navegador, usa el inglés cuando hace falta y permite elegir el idioma manualmente. Los libros, notas y el progreso se guardan en el dispositivo. La extensión usa el perfil actual de Chrome. La IA es opcional. Al usar un servicio en línea se pueden enviar el texto seleccionado, la pregunta y los fragmentos pertinentes. Las herramientas de línea de comandos del escritorio siguen sus propios ajustes de tratamiento de datos.

## Diseño basado en complementos

Glossa registra capacidades integradas como la lectura por formato, la consulta de palabras y el OCR en puntos de extensión definidos por el anfitrión. En el escritorio, los complementos de terceros pueden aportar temas y paneles de configuración o implementar consultas de diccionario, generación de preguntas y exportación de anotaciones.

Un manifiesto declara qué aporta cada complemento y qué permisos necesita. El código de terceros se ejecuta en un iframe aislado. El anfitrión valida las solicitudes a las funciones que expone. [Arquitectura de complementos (en chino)](https://github.com/andyxai/glossa/blob/main/docs/PLUGIN_ARCHITECTURE.md) · [Guía para desarrollar complementos (en chino)](https://github.com/andyxai/glossa/blob/main/docs/PLUGIN_DEVELOPER_GUIDE.md)

## Arquitectura

```mermaid
flowchart LR
    A["Importar un libro o documento"] --> B["Lector: renderizado, navegación y anclajes"]
    B --> C["Biblioteca local: subrayados, notas y progreso"]
    B --> D["Apps nativas: diccionario, traducción y respuestas con citas"]
    C --> E["Escritorio: capítulos, ejercicios y repaso"]
    D --> B
    E --> B
```

- **Motor de lectura.** Elige el gestor de formato y conserva ubicaciones de origen para marcadores, subrayados y citas. EPUB y PDF se muestran con Foliate JS y PDF.js.
- **Aplicaciones nativas.** React compone la interfaz. Tauri y Rust se encargan del acceso al sistema, y SQLite guarda los registros de la biblioteca, las anotaciones y el estudio.
- **Conocimiento e IA.** La recuperación busca pasajes dentro del ámbito seleccionado. Una pasarela dirige las solicitudes al servicio elegido. El escritorio usa los registros de capítulo y las ubicaciones de origen para preparar material de estudio.
- **Extensión de Chrome.** Usa Manifest V3, el motor de lectura compartido e IndexedDB para guardar archivos, marcadores y progreso.

## Documentación

- [Índice de documentación](https://github.com/andyxai/glossa/blob/main/docs/README.md) · [Guía de contribución (en inglés)](https://github.com/andyxai/glossa/blob/main/CONTRIBUTING.md)
- [llms.txt](https://github.com/andyxai/glossa/blob/main/llms.txt) · [Guía para asistentes de IA](https://github.com/andyxai/glossa/blob/main/docs/AI_ASSISTANT_GUIDE.md)

## Licencia

Glossa se distribuye bajo AGPL-3.0-only. Las notas de cada versión indican dónde obtener el código fuente correspondiente. Los componentes de terceros conservan sus avisos.
