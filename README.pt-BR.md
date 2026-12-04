<p align="center">
  <img src="assets/glossa.png" width="72" height="72" alt="">
</p>
<h1 align="center">Glossa</h1>
<p align="center"><strong>Pergunte ao livro e vá direto ao trecho original.</strong></p>
<p align="center">Leia seus EPUBs e PDFs off-line. Traduza sem sair da página, confira as respostas da IA no livro e revise o que aprendeu.</p>
<p align="center">
  <a href="https://github.com/andyxai/glossa/releases"><kbd><strong>↓ Baixar Glossa</strong></kbd></a>
  &nbsp; · &nbsp; <a href="#por-que-alice-segue-o-coelho-branco">Glossa em ação</a>
  &nbsp; · &nbsp; <a href="#arquitetura">Arquitetura</a>
</p>
<p align="center" dir="ltr">
  <a href="README.md" lang="en">English</a> · <a href="README.zh-CN.md" lang="zh-CN">简体中文</a> · <a href="README.zh-TW.md" lang="zh-TW">繁體中文</a> · <a href="README.ja.md" lang="ja">日本語</a> · <a href="README.ko.md" lang="ko">한국어</a> · <a href="README.ar.md" lang="ar" dir="rtl">العربية</a> · <a href="README.es.md" lang="es">Español</a> · <strong lang="pt-BR">Português do Brasil</strong>
</p>

## Por que Alice segue o Coelho Branco?

[![Glossa para computador com o início de Alice no País das Maravilhas e uma resposta de exemplo com link para o trecho original](assets/demo-reader.webp)](assets/demo-reader.webp)

A resposta aparece ao lado do livro. No computador, abra a referência para ir ao trecho do relógio de bolso do Coelho Branco no primeiro capítulo. A captura mostra uma resposta de exemplo.

- **Entenda uma frase difícil sem sair da página.** Selecione uma palavra ou um trecho para consultar o dicionário ou traduzir, e continue lendo na mesma página.
- **Confira a resposta no livro.** Faça perguntas sobre um trecho ou capítulo e abra a referência para ler o que o autor escreveu.
- **Veja quanto você lembra do capítulo.** No computador, faça anotações, responda a uma pergunta de prática e marque a próxima revisão usando repetição espaçada.

<p align="center" dir="ltr">
  <a href="assets/demo-japanese.webp"><img src="assets/demo-japanese.webp" width="49%" alt="EPUB japonês com escrita vertical e guias de pronúncia no Glossa para Chrome"></a>
  <a href="assets/demo-library.webp"><img src="assets/demo-library.webp" width="49%" alt="Biblioteca da extensão Glossa para Chrome com três EPUBs em inglês, japonês e espanhol"></a>
</p>

Escrita japonesa na vertical com guias de pronúncia e uma biblioteca de exemplo com três idiomas no Glossa para Chrome.

**Livros de exemplo** · [Alice no País das Maravilhas](https://www.gutenberg.org/ebooks/11) · [Trem noturno da Via Láctea](https://www.aozora.gr.jp/cards/000081/card456.html) · [Dom Quixote](https://www.gutenberg.org/ebooks/2000) · [Ilustração do Coelho Branco por John Tenniel](https://commons.wikimedia.org/wiki/File:Alice-white-rabbit.jpg)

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
