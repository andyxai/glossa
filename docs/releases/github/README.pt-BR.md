<p align="center">
  <img src="assets/glossa.png" width="72" height="72" alt="">
</p>
<h1 align="center">Glossa — Leitor de EPUB e PDF de código aberto</h1>
<p align="center"><strong>Traduza trechos com IA e faça perguntas sobre seus livros. As citações levam ao texto original.</strong></p>
<p align="center">Use o Qwen4 localmente com o Unsloth Studio em um PC com Windows ou em um Mac com hardware compatível.</p>
<p align="center">Leia off-line no computador, no Android ou no Chrome. No aplicativo para computador, você pode converter PDF digitalizado em EPUB com OCR local e estudar com revisão espaçada.</p>
<p align="center">
  <a href="#instalar-o-glossa"><strong>Instalar o Glossa</strong></a>
  &nbsp; · &nbsp; <a href="#experimentar-a-demo">Experimentar a demo</a>
  &nbsp; · &nbsp; <a href="#por-que-alice-segue-o-coelho-branco">Glossa em ação</a>
  &nbsp; · &nbsp; <a href="#configurar-a-ia">Configurar a IA</a>
</p>
<p align="center" dir="ltr">
  <a href="README.md" lang="en">English</a> · <a href="README.zh-CN.md" lang="zh-CN">简体中文</a> · <a href="README.zh-TW.md" lang="zh-TW">繁體中文</a> · <a href="README.ja.md" lang="ja">日本語</a> · <a href="README.ko.md" lang="ko">한국어</a> · <a href="README.ar.md" lang="ar" dir="rtl">العربية</a> · <a href="README.es.md" lang="es">Español</a> · <strong lang="pt-BR">Português do Brasil</strong>
</p>

## Por que Alice segue o Coelho Branco?

[![Glossa para computador com o início de Alice no País das Maravilhas e uma resposta de exemplo com link para o trecho original](assets/demo-reader.webp)](assets/demo-reader.webp)

A resposta aparece ao lado do livro. No computador, abra a referência para ir ao trecho do relógio de bolso do Coelho Branco no primeiro capítulo. A captura mostra uma resposta de exemplo.

### O que o Glossa faz com seus livros

- **Encontre o trecho que sustenta a resposta.** Pergunte «Onde o autor explica essa ideia?». O Glossa busca trechos relevantes e pode sinalizar quando faltam referências ou quando o apoio é fraco. Abra a fonte para voltar ao texto original.
- **Compare livros com suas anotações em mãos.** No computador, abra o assistente na biblioteca e pergunte «Como esses dois livros definem o mesmo conceito?». Ele pode pesquisar trechos indexados, destaques, anotações e páginas de conhecimento. No leitor, pergunte sobre um trecho, um capítulo ou o livro aberto.
- **Traduza enquanto lê.** Selecione um trecho ou traduza um capítulo pela barra do leitor. Você pode conferir o original, reabrir traduções salvas no aparelho e usar um glossário compartilhado para manter a mesma tradução dos termos.
- **Converta PDF digitalizado em EPUB com OCR local.** No computador, confira o texto reconhecido lado a lado com a página digitalizada e exporte para EPUB, Markdown ou PDF com texto ajustável.
- **Transforme um capítulo em uma sessão de estudo.** No computador, organize notas com fontes e mapas conceituais, gere questões, receba comentários sobre uma explicação sua e agende revisões espaçadas com FSRS.

[![O Glossa mostra um capítulo de Alice no País das Maravilhas em inglês com a tradução para tailandês abaixo dos parágrafos](assets/demo-ai-translation.webp)](assets/demo-ai-translation.webp)

Um capítulo de *Alice no País das Maravilhas* na interface de computador da demo do navegador. A tradução para tailandês é simulada.

[![Questionário de capítulo no Glossa para desktop, com a explicação da resposta e um link para o trecho original](assets/demo-ai-quiz.webp)](assets/demo-ai-quiz.webp)

Exemplo de questionário com a interface em chinês simplificado. Ao enviar uma resposta, você pode ler a explicação e abrir o trecho correspondente.

## Instalar o Glossa

Instale o aplicativo para computador com um comando no terminal, sem precisar clonar o repositório. No Windows, use o Git Bash.

```bash
glossa_install=$(curl -fsSL https://raw.githubusercontent.com/andyxai/glossa/main/install.sh) && bash -c "$glossa_install"
```

O script baixa o instalador da versão fixa `v0.2.0-rc.1`, verifica a soma SHA-256 e instala o aplicativo sem precisar de Node.js ou Rust. Funciona no macOS com Apple Silicon ou Intel (`~/Applications/Glossa.app`), no Windows x64 (NSIS para o usuário atual) e no Debian ou Ubuntu com x64 ou ARM64 (o APT pode pedir permissões via `sudo`).

Esta versão candidata tem pacotes do macOS sem notarização e um instalador do Windows não assinado. O APK do Android e o ZIP do Chrome podem ser baixados manualmente. [Glossa v0.2.0-rc.1](https://github.com/andyxai/glossa/releases/tag/v0.2.0-rc.1) · [Todas as versões](https://github.com/andyxai/glossa/releases)

Se você já clonou o repositório, pode instalar a versão publicada com `bash ./install.sh` na raiz do projeto. Para compilar e instalar o código da sua cópia local, execute `bash ./install.sh --source` no mesmo diretório. Você precisa do Node.js 24+, do Rust estável e das dependências do Tauri para o seu sistema. [Guia de desenvolvimento (em chinês)](https://github.com/andyxai/glossa/blob/main/docs/DEVELOPMENT.md)

## Experimentar a demo

Com **Node.js 24 ou superior** e **Python 3**, rode estes comandos no terminal.

```bash
git clone https://github.com/andyxai/glossa.git
cd glossa
npm ci
npm run demo
```

Abra <http://127.0.0.1:4173>. A prévia usa livros de exemplo e um backend simulado. Explore a navegação, a seleção de texto e os controles de tradução sem conta nem chave de API.

## Configurar a IA

Abra **Configurações → IA e modelos**, também pelo botão ao lado do campo do assistente. Escolha como começar.

1. **API de LLM on-line · computador e Android.** Adicione um provedor. Escolha uma predefinição como Anthropic ou Gemini, ou informe o tipo de API e a Base URL de um serviço compatível com OpenAI. Preencha o ID do modelo e a chave de API. Selecione o provedor adicionado como padrão do assistente e salve as configurações de IA.
2. **Modelo local · Unsloth Studio ou Ollama.** Em um PC com Windows x64 ou em um Mac com Apple Silicon, abra o Unsloth Studio e carregue uma variante quantizada de `Qwen4-35B-A3B` compatível com o seu hardware e a memória disponível. No Glossa, abra **Configurações → IA e modelos → Modelos locais**, clique em **Configurar o Unsloth**, informe o ID exato do modelo carregado e clique em **Adicionar**. Cole a chave de API do Studio no cartão do novo provedor e clique em **Salvar chave**. Depois, clique em **Definir como padrão** e **Salvar configurações de IA**. Em **Modelos locais**, você também pode baixar ou conectar um modelo do Ollama. Ative **Desativar chamadas de IA on-line** para usar apenas modelos locais. [Guia da Unsloth para executar o Qwen4 (em inglês)](https://unsloth.ai/docs/models/qwen4)
3. **CLI · computador.** Instale e faça login no Codex, Claude Code, Qwen Code ou Qoder no terminal. Detecte as ferramentas CLI novamente nas configurações ou selecione o executável. Selecione um trecho, escolha a CLI como fonte dessa solicitação e confira a prévia de envio. O Glossa entrega a pergunta e o trecho que você aprovou. A CLI usa a própria conta e o serviço on-line para a inferência.

[![Configurações de IA no computador com fontes padrão por tarefa e a CLI do Codex detectada](assets/demo-ai-setup.webp)](assets/demo-ai-setup.webp)

**Experimente em um livro.** Faça uma pergunta ao assistente, selecione texto para traduzir ou extrair pontos principais, ou traduza um capítulo pela barra de leitura. No computador, use o serviço de IA padrão para buscar no livro inteiro ou na biblioteca. Para usar uma CLI ou um provedor on-line específico com um trecho, selecione o texto e troque a fonte daquela solicitação. Defina padrões por tarefa, por exemplo, o serviço padrão para perguntas à biblioteca, Ollama para traduzir e Codex para resumir pontos principais.

## Leitura em outros idiomas

Você pode manter a interface em português do Brasil, traduzir um EPUB em tailandês para português e escolher outro idioma de destino em outro livro. Em **Idioma e tradução**, defina um idioma padrão ou um idioma para o livro aberto. O idioma das respostas do assistente tem uma configuração própria.

O seletor de tradução inclui tailandês, francês e russo, além dos idiomas da interface. A qualidade e a disponibilidade da tradução dependem do modelo configurado. Nos aplicativos nativos, o WordNet permite consultar termos em inglês e o CC-CEDICT oferece consultas de chinês para inglês, ambos off-line quando os dados estão instalados.

<p align="center" dir="ltr">
  <a href="assets/demo-japanese.webp"><img src="assets/demo-japanese.webp" width="49%" alt="EPUB japonês com escrita vertical e guias de pronúncia no Glossa para Chrome"></a>
  <a href="assets/demo-library.webp"><img src="assets/demo-library.webp" width="49%" alt="Biblioteca da extensão Glossa para Chrome com três EPUBs em inglês, japonês e espanhol"></a>
</p>

Nos EPUBs compatíveis, o leitor mantém a direção do texto original, como a escrita japonesa na vertical ou o árabe da direita para a esquerda. As imagens do Glossa para Chrome mostram um livro em japonês com guias de pronúncia e uma biblioteca em três idiomas.

**Livros de exemplo** · [Alice no País das Maravilhas](https://www.gutenberg.org/ebooks/11) · [Trem noturno da Via Láctea](https://www.aozora.gr.jp/cards/000081/card456.html) · [Dom Quixote](https://www.gutenberg.org/ebooks/2000) · [Ilustração do Coelho Branco por John Tenniel](https://commons.wikimedia.org/wiki/File:Alice-white-rabbit.jpg)

## Recursos por plataforma

| Recurso | Aplicativo de computador | Aplicativo Android | Extensão do Chrome |
| --- | --- | --- | --- |
| Importação e leitura off-line | EPUB, PDF, TXT, Markdown, HTML, DOCX e formatos compatíveis de livros e quadrinhos | EPUB, PDF e outros formatos locais compatíveis | EPUB e PDF |
| Ferramentas de leitura | Busca em pastas, marcadores, destaques, notas e progresso | Busca em pastas, marcadores, destaques, notas e progresso | Sumário, marcadores e progresso |
| Dicionários off-line | WordNet e CC-CEDICT nos pacotes padrão | WordNet e CC-CEDICT nos pacotes padrão | — |
| Tradução e perguntas sobre o livro | Serviços on-line configurados, modelos locais ou ferramentas de linha de comando compatíveis | Serviços on-line configurados | — |
| OCR local para livros digitalizados | Revisão e exportação para EPUB, Markdown ou PDF com texto ajustável | — | — |
| Ferramentas de estudo | Notas por capítulo, páginas de conhecimento, grafo de conceitos, exercícios, prática no estilo Feynman e revisões com FSRS | — | — |

A interface está disponível em oito idiomas. Por padrão segue o idioma do dispositivo ou navegador, usa o inglês quando o idioma não está disponível e permite a escolha manual. Livros, notas e progresso ficam no dispositivo. A extensão usa o perfil atual do Chrome. A IA é opcional. Ao usar um serviço on-line, o trecho selecionado, a pergunta e os fragmentos relevantes podem ser enviados ao serviço escolhido. As ferramentas de linha de comando seguem suas próprias configurações de tratamento de dados.

## Arquitetura baseada em plugins

Recursos integrados como leitura por formato, consulta de palavras e OCR são registrados em pontos de extensão do Glossa. No computador, plugins de terceiros podem acrescentar temas e painéis de configuração ou oferecer consultas a dicionários, geração de exercícios e exportação de anotações.

O manifesto declara os recursos e as permissões de cada plugin. O código de terceiros roda em um iframe isolado. O aplicativo hospedeiro valida as chamadas às funções que disponibiliza. [Arquitetura de plugins (em chinês)](https://github.com/andyxai/glossa/blob/main/docs/PLUGIN_ARCHITECTURE.md) · [Guia de desenvolvimento de plugins (em chinês)](https://github.com/andyxai/glossa/blob/main/docs/PLUGIN_DEVELOPER_GUIDE.md)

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
- **Extensão do Chrome.** Usa Manifest V3, o motor de leitura compartilhado e IndexedDB para armazenar arquivos, marcadores e progresso.

## Documentação

- [Índice da documentação](https://github.com/andyxai/glossa/blob/main/docs/README.md) · [Guia de contribuição (em inglês)](https://github.com/andyxai/glossa/blob/main/CONTRIBUTING.md)
- [llms.txt](https://github.com/andyxai/glossa/blob/main/llms.txt) · [Guia para assistentes de IA](https://github.com/andyxai/glossa/blob/main/docs/AI_ASSISTANT_GUIDE.md)

## Licença

O Glossa é distribuído sob AGPL-3.0-only. As notas de cada versão indicam onde encontrar o código-fonte correspondente. Os componentes de terceiros preservam seus avisos.
