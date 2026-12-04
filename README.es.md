# Glossa — Lector de EPUB y PDF con almacenamiento local y traducción con IA

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [العربية](README.ar.md) · [Español](README.es.md) · [Português (Brasil)](README.pt-BR.md)

Glossa es una aplicación de código abierto para leer libros electrónicos y estudiar en computadoras y dispositivos Android. Importa tus libros, traduce un pasaje mientras lees y haz preguntas sobre el texto. Si una respuesta cita un pasaje, puedes abrirlo en el lector para comprobarlo. En la versión de escritorio puedes convertir los capítulos en apuntes y ejercicios para repasarlos con repetición espaciada.

## Qué puedes hacer

- **Importa, lee y anota tus libros.** Admite EPUB, PDF, TXT, Markdown, HTML, DOCX, MOBI/AZW/AZW3, FB2/FBZ y CBZ. Busca libros en tus carpetas y guarda marcadores, anotaciones y el punto donde dejaste la lectura. Las opciones de diseño, como el texto vertical y la lectura de derecha a izquierda, dependen del formato.
- **Traduce en el lector y comprueba las respuestas de la IA en el original.** Traduce un pasaje seleccionado o un capítulo, o pregunta sobre el contenido del libro. El asistente puede buscar pasajes relacionados y enlazarlos en la respuesta.
- **Estudia en la versión de escritorio.** Organiza los capítulos en apuntes, páginas wiki y un grafo de relaciones entre entidades. Genera ejercicios, explica conceptos con tus propias palabras siguiendo la técnica de Feynman y programa repasos espaciados con FSRS.
- **Lee sin conexión y elige tu proveedor de IA.** Los libros, el progreso y las anotaciones se guardan en tu dispositivo. Si instalas los datos de WordNet y CC-CEDICT, puedes consultar los diccionarios sin conexión. La versión de escritorio admite servicios en línea, inferencia local y herramientas de línea de comandos (CLI). En Android, la traducción y las preguntas usan IA en línea.

La IA es opcional. Al usar un servicio en línea, las solicitudes pueden incluir el texto seleccionado, tu pregunta y el contexto recuperado del libro o de tus notas. En la versión de escritorio, las herramientas CLI siguen su propia configuración de tratamiento de datos. Consulta la [configuración por plataforma](apps/desktop/platform-profiles.json) y la [política de seguridad (en inglés)](SECURITY.md).

## Prueba la demo en el navegador

Con **Node.js 24 o posterior** y **Python 3**, ejecuta estos comandos en la raíz del repositorio.

```bash
npm ci
npm run demo
```

Abre <http://127.0.0.1:4173>. La demo utiliza libros de muestra y respuestas simuladas del servidor. Prueba el índice, la selección de texto y la interfaz de traducción sin cuenta ni clave de API. Pulsa Ctrl+C para detener el servidor.

## Instala o compila desde el código fuente

Glossa está en fase de versión candidata. Consulta las descargas publicadas en [GitHub Releases](https://github.com/andyxai/glossa/releases) y el estado de verificación de los paquetes y dispositivos en el [índice de notas de versión (en chino simplificado)](docs/releases/README.md).

Ejecuta `npm run dev` para iniciar la aplicación nativa de escritorio o `npm run build` para crear un paquete de escritorio. Los requisitos y pasos para empaquetar en macOS, Windows, Linux y Android están en la [guía de desarrollo (en chino simplificado)](docs/DEVELOPMENT.md).

## Documentación y contribuciones

- [Índice de documentación (en chino e inglés)](docs/README.md)
- [Guía de contribución (en inglés)](CONTRIBUTING.md) · [Guía de internacionalización (en inglés)](docs/INTERNATIONALIZATION.md)
- [Arquitectura (en chino simplificado)](docs/ARCHITECTURE.md) · [Guía de desarrollo de plugins (en chino simplificado)](docs/PLUGIN_DEVELOPER_GUIDE.md) · [Ejemplo del SDK público](examples/sdk-sample/README.md)

El SDK permite añadir temas, servicios de consulta de palabras y paneles de configuración a la versión de escritorio. Los plugins ejecutables de terceros se ejecutan en iframes aislados, con permisos que verifica la aplicación. Consulta la [arquitectura de plugins (en chino simplificado)](docs/PLUGIN_ARCHITECTURE.md).

Glossa se distribuye con la licencia [AGPL-3.0-only](LICENSE) y la API pública de plugins con la [MIT](packages/plugin-api/LICENSE). Consulta también la [excepción de enlace para plugins](LICENSE-EXCEPTION) y los [avisos de terceros](NOTICE).
