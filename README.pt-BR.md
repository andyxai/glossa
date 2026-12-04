# Glossa — Leitor de EPUB e PDF com armazenamento local e tradução por IA

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [العربية](README.ar.md) · [Español](README.es.md) · [Português (Brasil)](README.pt-BR.md)

O Glossa é um aplicativo de código aberto para ler livros digitais e estudar no computador e no Android. Importe seus livros, traduza trechos durante a leitura e faça perguntas sobre o texto. Quando uma resposta citar um trecho, abra a passagem no leitor para conferir a fonte. No computador, você também pode transformar os capítulos em anotações e exercícios para revisão espaçada.

## O que você pode fazer

- **Importe, leia e anote seus livros.** O Glossa aceita EPUB, PDF, TXT, Markdown, HTML, DOCX, MOBI/AZW/AZW3, FB2/FBZ e CBZ. Busque livros em pastas e salve marcadores, anotações e o ponto em que você parou. Opções de layout como texto vertical e leitura da direita para a esquerda variam conforme o formato.
- **Traduza no leitor e confira as respostas da IA no original.** Traduza um trecho selecionado ou um capítulo, ou faça perguntas sobre o livro. O assistente pode encontrar trechos relevantes e incluir links para o texto original na resposta.
- **Estude no computador.** Organize o conteúdo dos capítulos em anotações, páginas wiki e um grafo de relações entre entidades. Gere exercícios, use a técnica de Feynman para explicar conceitos com suas próprias palavras e programe revisões espaçadas com o FSRS.
- **Leia offline e escolha seu provedor de IA.** Seus livros, seu progresso e suas anotações ficam no dispositivo. Com os dados dos dicionários instalados, você pode consultar o WordNet e o CC-CEDICT offline. A versão para computador oferece serviços online, inferência local e ferramentas de linha de comando (CLI). No Android, a tradução e as perguntas usam IA online.

O uso de IA é opcional. Ao usar um serviço online, as solicitações podem incluir o texto selecionado, sua pergunta e o contexto recuperado do livro ou de suas anotações. No computador, as ferramentas de CLI seguem as próprias configurações de tratamento de dados. Consulte a [configuração por plataforma](apps/desktop/platform-profiles.json) e a [política de segurança (em inglês)](SECURITY.md).

## Experimente a demonstração no navegador

Com **Node.js 24 ou superior** e **Python 3**, execute estes comandos na raiz do repositório.

```bash
npm ci
npm run demo
```

Abra <http://127.0.0.1:4173>. A demonstração usa livros de exemplo e respostas simuladas do servidor. Você pode testar o sumário, a seleção de texto e a interface de tradução sem conta ou chave de API. Pressione Ctrl+C para encerrar o servidor.

## Instale ou compile a partir do código-fonte

O Glossa está em fase de versão candidata. Veja os downloads publicados no [GitHub Releases](https://github.com/andyxai/glossa/releases) e o estado da verificação de pacotes e dispositivos no [índice de notas de versão (em chinês simplificado)](docs/releases/README.md).

Execute `npm run dev` para iniciar o aplicativo nativo no computador ou `npm run build` para gerar um pacote para desktop. O [guia de desenvolvimento (em chinês simplificado)](docs/DEVELOPMENT.md) traz os requisitos e as etapas de empacotamento para macOS, Windows, Linux e Android.

## Documentação e contribuições

- [Índice da documentação (em chinês e inglês)](docs/README.md)
- [Guia de contribuição (em inglês)](CONTRIBUTING.md) · [Guia de internacionalização (em inglês)](docs/INTERNATIONALIZATION.md)
- [Arquitetura (em chinês simplificado)](docs/ARCHITECTURE.md) · [Guia de desenvolvimento de plugins (em chinês simplificado)](docs/PLUGIN_DEVELOPER_GUIDE.md) · [Exemplo do SDK público](examples/sdk-sample/README.md)

O SDK permite adicionar temas, serviços de consulta de palavras e painéis de configuração à versão para computador. Plugins executáveis de terceiros rodam em iframes isolados, com permissões verificadas pelo aplicativo. Consulte a [arquitetura de plugins (em chinês simplificado)](docs/PLUGIN_ARCHITECTURE.md).

O Glossa é distribuído sob a licença [AGPL-3.0-only](LICENSE), e a API pública de plugins, sob a licença [MIT](packages/plugin-api/LICENSE). Consulte a [exceção de vinculação para plugins](LICENSE-EXCEPTION) e os [avisos de terceiros](NOTICE).
