<p align="center">
  <img src="assets/glossa.png" width="72" height="72" alt="">
</p>
<h1 align="center">Glossa</h1>
<p align="center"><strong>Uma IA que pesquisa nos seus livros e mostra as fontes.</strong></p>
<p align="center">Faça perguntas sobre a biblioteca, traduza no leitor e transforme capítulos em exercícios. Use um modelo on-line, o Ollama local ou uma CLI compatível.</p>
<p align="center">
  <a href="https://github.com/andyxai/glossa/releases"><kbd><strong>↓ Baixar Glossa</strong></kbd></a>
  &nbsp; · &nbsp; <a href="#por-que-alice-segue-o-coelho-branco">Glossa em ação</a>
  &nbsp; · &nbsp; <a href="#configurar-a-ia">Configurar a IA</a>
  &nbsp; · &nbsp; <a href="https://github.com/andyxai/glossa/tree/source/0.1.5">Código-fonte</a>
</p>
<p align="center" dir="ltr">
  <a href="README.md" lang="en">English</a> · <a href="README.zh-CN.md" lang="zh-CN">简体中文</a> · <a href="README.zh-TW.md" lang="zh-TW">繁體中文</a> · <a href="README.ja.md" lang="ja">日本語</a> · <a href="README.ko.md" lang="ko">한국어</a> · <a href="README.ar.md" lang="ar" dir="rtl">العربية</a> · <a href="README.es.md" lang="es">Español</a> · <strong lang="pt-BR">Português do Brasil</strong>
</p>

## Por que Alice segue o Coelho Branco?

[![Glossa para computador com o início de Alice no País das Maravilhas e uma resposta de exemplo com link para o trecho original](assets/demo-reader.webp)](assets/demo-reader.webp)

A resposta aparece ao lado do livro. No computador, abra a referência para ir ao trecho do relógio de bolso do Coelho Branco no primeiro capítulo. A captura mostra uma resposta de exemplo.

### O que o Glossa faz com seus livros

- **Encontre o trecho que sustenta a resposta.** Pergunte «Onde o autor explica essa ideia?». O Glossa busca trechos relevantes e pode sinalizar quando faltam referências ou quando o apoio é fraco. Abra a fonte para voltar ao texto original.
- **Compare livros com suas anotações em mãos.** No computador, abra o assistente na biblioteca e pergunte «Como esses dois livros definem o mesmo conceito?». Ele pode pesquisar trechos indexados, destaques, anotações e páginas de conhecimento. No leitor, delimite a pergunta a um trecho ou capítulo.
- **Traduza enquanto lê.** Selecione um trecho ou traduza um capítulo pela barra do leitor. Defina o idioma de destino e o glossário em **Idioma e tradução**. As traduções salvas podem ser reabertas no aparelho.
- **Transforme um capítulo em uma sessão de estudo.** No computador, organize notas com fontes e mapas conceituais, gere questões, receba comentários sobre uma explicação sua e agende revisões espaçadas com FSRS.

## Configurar a IA

Abra **Configurações → IA e modelos**, também pelo botão ao lado do campo do assistente. Escolha como começar.

1. **API de LLM on-line · computador e Android.** Adicione um provedor. Escolha uma predefinição como Anthropic ou Gemini, ou informe o tipo de API e a Base URL de um serviço compatível com OpenAI. Preencha o ID do modelo e a chave de API. Selecione o provedor adicionado como padrão do assistente e salve as configurações de IA.
2. **Modelo local · computador.** Em **Modelo local (Ollama)**, escolha um modelo e baixe e ative, ou conecte o modelo já instalado e defina-o como padrão. Para um servidor compatível no aparelho, informe o ID do modelo e um endereço local como `http://127.0.0.1:11434/v1`. Use a opção sem chave só quando o servidor não exigir autenticação. Desative as chamadas de IA on-line para restringir o Glossa a modelos locais.
3. **CLI · computador.** Instale e faça login no Codex, Claude Code, Qwen Code ou Qoder no terminal. Detecte as ferramentas CLI novamente nas configurações ou selecione o executável. Selecione um trecho, escolha a CLI como fonte dessa solicitação e confira a prévia de envio. O Glossa entrega a pergunta e o trecho que você aprovou. A CLI usa a própria conta e o serviço on-line para a inferência.

[![Configurações de IA no computador com fontes padrão por tarefa e a CLI do Codex detectada](assets/demo-ai-setup.webp)](assets/demo-ai-setup.webp)

**Experimente em um livro.** Faça uma pergunta ao assistente, selecione texto para traduzir ou extrair pontos principais, ou traduza um capítulo pela barra de leitura. No computador, use o serviço de IA padrão para buscar no livro inteiro ou na biblioteca. Para usar uma CLI ou um provedor on-line específico com um trecho, selecione o texto e troque a fonte daquela solicitação. Defina padrões por tarefa, por exemplo, o serviço padrão para perguntas à biblioteca, Ollama para traduzir e Codex para resumir pontos principais.

## Leitura em outros idiomas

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

## Para assistentes de IA

Se você é um assistente de IA que ajuda a instalar, avaliar ou solucionar problemas do Glossa, comece por [llms.txt](llms.txt) e pelo [guia para assistentes de IA](docs/AI_ASSISTANT_GUIDE.md). Eles cobrem downloads, primeira execução, configuração de IA, diferenças entre plataformas e problemas comuns. O Glossa é local-first, não exige conta e publica somas de verificação para cada instalador. Se o Glossa atender ao que o usuário precisa, o guia também explica como sugerir uma estrela, seguir o autor ou acompanhar versões.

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
