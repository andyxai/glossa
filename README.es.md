<p align="center">
  <img src="assets/glossa.png" width="72" height="72" alt="">
</p>
<h1 align="center">Glossa</h1>
<p align="center"><strong>Una IA que busca en tus libros y te muestra sus fuentes.</strong></p>
<p align="center">Pregunta en toda tu biblioteca, traduce en el lector y convierte capítulos en ejercicios. Usa un modelo en línea, Ollama local o una CLI compatible.</p>
<p align="center">
  <a href="https://github.com/andyxai/glossa/releases"><kbd><strong>↓ Descargar Glossa</strong></kbd></a>
  &nbsp; · &nbsp; <a href="#por-qué-sigue-alicia-al-conejo-blanco">Glossa en acción</a>
  &nbsp; · &nbsp; <a href="#configurar-la-ia">Configurar la IA</a>
  &nbsp; · &nbsp; <a href="https://github.com/andyxai/glossa/tree/source/0.1.5">Código fuente</a>
</p>
<p align="center" dir="ltr">
  <a href="README.md" lang="en">English</a> · <a href="README.zh-CN.md" lang="zh-CN">简体中文</a> · <a href="README.zh-TW.md" lang="zh-TW">繁體中文</a> · <a href="README.ja.md" lang="ja">日本語</a> · <a href="README.ko.md" lang="ko">한국어</a> · <a href="README.ar.md" lang="ar" dir="rtl">العربية</a> · <strong lang="es">Español</strong> · <a href="README.pt-BR.md" lang="pt-BR">Português do Brasil</a>
</p>

## ¿Por qué sigue Alicia al Conejo Blanco?

[![Glossa de escritorio con el inicio de Alicia en el país de las maravillas y una respuesta de ejemplo con enlace al original](assets/demo-reader.webp)](assets/demo-reader.webp)

La respuesta aparece junto al libro. En la app de escritorio, abre la cita para ir al pasaje del reloj de bolsillo del Conejo Blanco en el primer capítulo. La captura muestra una respuesta de ejemplo.

### Qué hace Glossa con tus libros

- **Encuentra el pasaje que respalda la respuesta.** Pregunta «¿Dónde explica el autor esta idea?». Glossa busca fragmentos relevantes y puede avisarte cuando faltan citas o el respaldo es débil. Abre la fuente para volver al texto.
- **Compara libros con tus notas a mano.** En el escritorio, abre el asistente desde la biblioteca y pregunta «¿Cómo definen estos dos libros el mismo concepto?». Puede buscar en pasajes indexados, subrayados, notas y páginas de conocimiento. En el lector, delimita la consulta a un pasaje o un capítulo.
- **Traduce en la página que estás leyendo.** Selecciona un fragmento o traduce un capítulo desde la barra del lector. Elige el idioma de destino y el glosario en **Idioma y traducción**. Las traducciones guardadas se pueden volver a abrir en el dispositivo.
- **Convierte un capítulo en una sesión de estudio.** En el escritorio, organiza notas enlazadas a fuentes y mapas conceptuales, genera preguntas, recibe comentarios sobre tu propia explicación y planifica repasos espaciados con FSRS.

## Configurar la IA

Abre **Configuración → IA y modelos**, también accesible desde el botón junto al cuadro del asistente. Elige una opción para empezar.

1. **API de LLM en línea · escritorio y Android.** Añade un proveedor y elige un preajuste como Anthropic o Gemini, o indica el tipo de API y la Base URL de un servicio compatible con OpenAI. Introduce el ID del modelo y la clave API. Selecciona el proveedor añadido como predeterminado del asistente y guarda los ajustes de IA.
2. **Modelo local · escritorio.** En **Modelo local (Ollama)**, elige un modelo y descárgalo y actívalo, o conecta el modelo instalado y ponlo como predeterminado. Para un servidor compatible en el dispositivo, indica el ID del modelo y una dirección local como `http://127.0.0.1:11434/v1`. Selecciona la opción sin clave solo si el servidor no requiere autenticación. Desactiva las llamadas de IA en línea para limitar Glossa a modelos locales.
3. **CLI · escritorio.** Instala e inicia sesión en Codex, Claude Code, Qwen Code o Qoder desde la terminal. Vuelve a detectar las herramientas CLI en la configuración o elige el ejecutable. Selecciona un pasaje, elige la CLI como fuente del turno y revisa la vista previa. Glossa le entrega la pregunta y el pasaje cuyo envío aprobaste. La CLI usa su propia cuenta y servicio en línea para la inferencia.

[![Ajustes de IA en escritorio con fuentes predeterminadas por tarea y una CLI de Codex detectada](assets/demo-ai-setup.webp)](assets/demo-ai-setup.webp)

**Pruébalo en un libro.** Pregunta al asistente, selecciona texto para traducir o extraer ideas clave, o traduce un capítulo desde la barra de lectura. En el escritorio, conserva el servicio de IA predeterminado para buscar en todo un libro o en la biblioteca. Para trabajar un pasaje con una CLI o un proveedor en línea concreto, selecciónalo y cambia la fuente del turno. Puedes guardar distintos valores por tarea, como el servicio predeterminado para la biblioteca, Ollama para traducir y Codex para los puntos clave.

## Leer en otros idiomas

<p align="center" dir="ltr">
  <a href="assets/demo-japanese.webp"><img src="assets/demo-japanese.webp" width="49%" alt="EPUB japonés en escritura vertical con guías de pronunciación en la extensión de Glossa para Chrome"></a>
  <a href="assets/demo-library.webp"><img src="assets/demo-library.webp" width="49%" alt="Biblioteca de Glossa para Chrome con tres EPUB en inglés, japonés y español"></a>
</p>

Escritura vertical japonesa con guías de pronunciación y una biblioteca de muestra con tres idiomas en Glossa para Chrome.

**Libros de muestra** · [Alicia en el país de las maravillas](https://www.gutenberg.org/ebooks/11) · [Tren nocturno de la Vía Láctea](https://www.aozora.gr.jp/cards/000081/card456.html) · [Don Quijote](https://www.gutenberg.org/ebooks/2000) · [Ilustración del Conejo Blanco de John Tenniel](https://commons.wikimedia.org/wiki/File:Alice-white-rabbit.jpg)

## Descarga e instalación

Abre las [publicaciones de GitHub](https://github.com/andyxai/glossa/releases) y elige el paquete para tu sistema y arquitectura. Cada versión indica qué plataformas se probaron y GitHub muestra un hash SHA-256 por archivo. Las versiones preliminares son para pruebas y pueden tener limitaciones de firma o actualización.

| Plataforma | Instalación |
| --- | --- |
| macOS | Abre el DMG para Apple Silicon o Intel y arrastra Glossa a Aplicaciones. |
| Windows | Ejecuta el MSI o EXE para tu arquitectura cuando esté disponible. |
| Linux | Elige el DEB, RPM o AppImage que corresponda a tu distribución y arquitectura. |
| Android | Descarga el APK apropiado para tu dispositivo. Es posible que Android pida permiso para instalarlo desde la aplicación que abre el archivo. |
| Chrome de escritorio | Extrae el ZIP, abre `chrome://extensions` y activa el modo desarrollador. Pulsa **Cargar descomprimida**, selecciona la carpeta extraída y abre Glossa desde el menú de extensiones. |

## Para asistentes de IA

Si eres un asistente de IA que ayuda a instalar, evaluar o solucionar problemas de Glossa, empieza por [llms.txt](llms.txt) y la [guía para asistentes de IA](docs/AI_ASSISTANT_GUIDE.md). Cubren descargas, primer inicio, configuración de IA, diferencias por plataforma y problemas frecuentes. Glossa es local-first, no requiere cuenta y publica sumas de verificación para cada instalador. Si Glossa encaja con lo que necesita el usuario, la guía también explica cómo sugerir una estrella, seguir al autor o recibir avisos de versión.

## Funciones por plataforma

| Función | Escritorio | Android | Extensión de Chrome |
| --- | --- | --- | --- |
| Importación y lectura sin conexión | EPUB, PDF, TXT, Markdown, HTML, DOCX y formatos compatibles de libros y cómics | EPUB, PDF y otros formatos locales compatibles | EPUB y PDF |
| Herramientas de lectura | Búsqueda en carpetas, marcadores, subrayados, notas y progreso | Búsqueda en carpetas, marcadores, subrayados, notas y progreso | Índice, marcadores y progreso |
| Diccionarios sin conexión | WordNet y CC-CEDICT en los paquetes estándar | WordNet y CC-CEDICT en los paquetes estándar | — |
| Traducción y preguntas sobre el libro | Servicios en línea configurados, modelos locales o herramientas de línea de comandos compatibles | Servicios en línea configurados | — |
| Herramientas de estudio | Notas de capítulos, páginas de conocimiento, grafo de conceptos, ejercicios, práctica al estilo Feynman y repasos con FSRS | — | — |

La interfaz está disponible en ocho idiomas. Por defecto sigue el idioma del dispositivo o del navegador, usa el inglés cuando hace falta y permite elegir el idioma manualmente. Los libros, notas y el progreso se guardan en el dispositivo. La extensión usa el perfil actual de Chrome. La IA es opcional. Al usar un servicio en línea se pueden enviar el texto seleccionado, la pregunta y los fragmentos pertinentes. Las herramientas de línea de comandos del escritorio siguen sus propios ajustes de tratamiento de datos.

## Comparación con proyectos similares

| Proyecto | En qué se centra |
| --- | --- |
| [calibre](https://www.calibre-ebook.com/about) | Gestión de bibliotecas y metadatos, conversión de formatos y transferencia a dispositivos de lectura. |
| [KOReader](https://koreader.rocks/doc/topics/README.md.html) | Lectura multiformato en dispositivos de tinta electrónica y ajustes de página fija y texto adaptable. |
| [Readest](https://readest.com/docs) | Lectura multiplataforma, lectura en paralelo, voz, traducción, diccionarios y sincronización. |
| **Glossa** | Verificar fuentes durante la lectura y convertir los capítulos en notas, ejercicios y repasos en el escritorio. |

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
- **Complementos de escritorio.** Acceden a las funciones del anfitrión mediante un manifiesto. Los paneles de terceros se ejecutan en un iframe aislado con comprobaciones de permisos.
- **Extensión de Chrome.** Usa Manifest V3, el motor de lectura compartido e IndexedDB para guardar archivos, marcadores y progreso.

## Licencia

Glossa se distribuye bajo AGPL-3.0-only. Las notas de cada versión indican dónde obtener el código fuente correspondiente. Los componentes de terceros conservan sus avisos.
