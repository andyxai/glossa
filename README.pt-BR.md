<p align="center">
  <img src="assets/glossa.png" width="92" height="92" alt="">
</p>
<h1 align="center">Glossa</h1>
<p align="center"><strong>Um leitor EPUB e PDF para ler e estudar com seus arquivos no dispositivo</strong></p>
<p align="center">
  <a href="https://github.com/andyxai/glossa/releases"><kbd><strong>↓ Baixar Glossa</strong></kbd></a>
  &nbsp; · &nbsp; <a href="#recursos-por-plataforma">Recursos</a>
  &nbsp; · &nbsp; <a href="#arquitetura">Arquitetura</a>
</p>
<p align="center" dir="ltr">
  <a href="README.md" lang="en">English</a> · <a href="README.zh-CN.md" lang="zh-CN">简体中文</a> · <a href="README.zh-TW.md" lang="zh-TW">繁體中文</a> · <a href="README.ja.md" lang="ja">日本語</a> · <a href="README.ko.md" lang="ko">한국어</a> · <a href="README.ar.md" lang="ar" dir="rtl">العربية</a> · <a href="README.es.md" lang="es">Español</a> · <strong lang="pt-BR">Português do Brasil</strong>
</p>

Importe seus livros, leia off-line e guarde destaques e notas. Você pode selecionar um trecho para consultar o dicionário ou traduzir, fazer perguntas sobre o livro e abrir as citações da resposta para conferir o texto original. No computador, organize capítulos em notas, gere exercícios e faça revisões espaçadas com o FSRS.

## Download e instalação

Abra as [versões no GitHub](https://github.com/andyxai/glossa/releases) e escolha o instalador para seu sistema e arquitetura. Cada versão registra as plataformas testadas, e o GitHub exibe o hash SHA-256 de cada arquivo. Versões preliminares são destinadas a testes e podem ter limitações de assinatura ou atualização.

| Plataforma | Instalação |
| --- | --- |
| macOS | Abra o DMG para Apple Silicon ou Intel e arraste o Glossa para Aplicativos. |
| Windows | Execute o MSI ou EXE para sua arquitetura, quando disponível. |
| Linux | Escolha o DEB, RPM ou AppImage adequado à sua distribuição e arquitetura. |
| Android | Baixe o APK para seu dispositivo. O Android pode pedir autorização para instalar pelo aplicativo que abriu o arquivo. |
| Chrome no computador | Extraia o ZIP e abra `chrome://extensions`. Ative o modo do desenvolvedor e use **Carregar sem compactação** para selecionar a pasta. Abra o Glossa no menu de extensões. |

## Recursos por plataforma

| Recurso | Aplicativo de computador | Aplicativo Android | Extensão do Chrome |
| --- | --- | --- | --- |
| Importação e leitura off-line | EPUB, PDF, TXT, Markdown, HTML, DOCX e formatos compatíveis de livros e quadrinhos | EPUB, PDF e outros formatos locais compatíveis | EPUB e PDF |
| Ferramentas de leitura | Busca em pastas, marcadores, destaques, notas e progresso | Busca em pastas, marcadores, destaques, notas e progresso | Sumário, marcadores e progresso |
| Dicionários off-line | WordNet e CC-CEDICT nos pacotes padrão | WordNet e CC-CEDICT nos pacotes padrão | — |
| Tradução e perguntas sobre o livro | Serviços on-line configurados, modelos locais ou ferramentas de linha de comando compatíveis | Serviços on-line configurados | — |
| Ferramentas de estudo | Notas por capítulo, páginas de conhecimento, grafo de conceitos, exercícios, prática no estilo Feynman e revisões com FSRS | — | — |

A interface está disponível em oito idiomas. Por padrão segue o idioma do dispositivo ou navegador, usa o inglês quando o idioma não está disponível e permite a escolha manual. Livros, notas e progresso ficam no dispositivo. A extensão usa o perfil atual do Chrome. A IA é opcional. Ao usar um serviço on-line, o trecho selecionado, a pergunta e os fragmentos relevantes podem ser enviados ao serviço escolhido. As ferramentas de linha de comando seguem suas próprias configurações de tratamento de dados.

## Comparação com projetos semelhantes

| Projeto | Foco |
| --- | --- |
| [calibre](https://www.calibre-ebook.com/about) | Organização da biblioteca e dos metadados, conversão de formatos e transferência para leitores digitais. |
| [KOReader](https://koreader.rocks/doc/topics/README.md.html) | Leitura de vários formatos em telas de tinta eletrônica, com ajustes de página fixa e texto fluido. |
| [Readest](https://readest.com/docs) | Leitura em várias plataformas, leitura lado a lado, narração, tradução, dicionários e sincronização. |
| **Glossa** | Conferir fontes durante a leitura e transformar capítulos em notas, exercícios e revisões no computador. |

Ao ler um livro didático, você pode destacar uma definição, perguntar como ela se relaciona a um conceito do capítulo anterior, conferir as citações e retomar o mesmo conteúdo durante a revisão.

## Arquitetura

```mermaid
flowchart LR
    A["Importar livro ou documento"] --> B["Leitor: renderização, navegação e âncoras"]
    B --> C["Biblioteca local: destaques, notas e progresso"]
    B --> D["Apps nativos: dicionário, tradução e respostas com citações"]
    C --> E["Computador: capítulos, exercícios e revisão"]
    D --> B
    E --> B
```

- **Motor de leitura.** Seleciona o processador do formato e registra posições no original para marcadores, destaques e citações. Usa Foliate JS e PDF.js para exibir EPUB e PDF.
- **Aplicativos nativos.** O React compõe a interface. Tauri e Rust cuidam do acesso ao sistema, e o SQLite guarda dados da biblioteca, anotações e estudos.
- **Conhecimento e IA.** O mecanismo de busca localiza trechos na seleção solicitada e o gateway direciona a solicitação ao serviço escolhido. As ferramentas de estudo usam registros de capítulos e posições no original.
- **Plugins de computador.** Conectam-se aos recursos do aplicativo por meio de um manifesto e da interface do anfitrião. Painéis de terceiros rodam em um iframe isolado com validação de permissões.
- **Extensão do Chrome.** Usa Manifest V3, o motor de leitura compartilhado e IndexedDB para armazenar arquivos, marcadores e progresso.

## Licença

O Glossa é distribuído sob AGPL-3.0-only. As notas de cada versão indicam onde encontrar o código-fonte correspondente. Os componentes de terceiros preservam seus avisos.
