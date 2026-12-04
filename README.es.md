<p align="center">
  <img src="assets/glossa.png" width="92" height="92" alt="">
</p>
<h1 align="center">Glossa</h1>
<p align="center"><strong>Un lector EPUB y PDF para leer y estudiar con tus archivos en el dispositivo</strong></p>
<p align="center">
  <a href="https://github.com/andyxai/glossa/releases"><kbd><strong>↓ Descargar Glossa</strong></kbd></a>
  &nbsp; · &nbsp; <a href="#funciones-por-plataforma">Funciones</a>
  &nbsp; · &nbsp; <a href="#arquitectura">Arquitectura</a>
</p>
<p align="center" dir="ltr">
  <a href="README.md" lang="en">English</a> · <a href="README.zh-CN.md" lang="zh-CN">简体中文</a> · <a href="README.zh-TW.md" lang="zh-TW">繁體中文</a> · <a href="README.ja.md" lang="ja">日本語</a> · <a href="README.ko.md" lang="ko">한국어</a> · <a href="README.ar.md" lang="ar" dir="rtl">العربية</a> · <strong lang="es">Español</strong> · <a href="README.pt-BR.md" lang="pt-BR">Português do Brasil</a>
</p>

Importa tus libros, lee sin conexión y guarda subrayados y notas. Puedes seleccionar un pasaje para consultarlo en el diccionario o traducirlo, preguntar sobre el libro y abrir las citas de una respuesta para comprobar el texto original. En el escritorio puedes organizar capítulos en notas y ejercicios y repasarlos con repetición espaciada mediante FSRS.

## Descarga e instalación

Abre las [publicaciones de GitHub](https://github.com/andyxai/glossa/releases) y elige el paquete para tu sistema y arquitectura. Cada versión indica qué plataformas se probaron y GitHub muestra un hash SHA-256 por archivo. Las versiones preliminares son para pruebas y pueden tener limitaciones de firma o actualización.

| Plataforma | Instalación |
| --- | --- |
| macOS | Abre el DMG para Apple Silicon o Intel y arrastra Glossa a Aplicaciones. |
| Windows | Ejecuta el MSI o EXE para tu arquitectura cuando esté disponible. |
| Linux | Elige el DEB, RPM o AppImage que corresponda a tu distribución y arquitectura. |
| Android | Descarga el APK apropiado para tu dispositivo. Es posible que Android pida permiso para instalarlo desde la aplicación que abre el archivo. |
| Chrome de escritorio | Extrae el ZIP, abre `chrome://extensions` y activa el modo desarrollador. Pulsa **Cargar descomprimida**, selecciona la carpeta extraída y abre Glossa desde el menú de extensiones. |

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

Por ejemplo, al leer un manual puedes subrayar una definición, preguntar cómo se relaciona con un concepto de un capítulo anterior y abrir las citas para comprobarlo. Más adelante puedes repasar ese mismo contenido en el escritorio.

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
