<p align="center">
  <img src="assets/glossa.png" width="72" height="72" alt="">
</p>
<h1 align="center">Glossa — 오픈 소스 EPUB·PDF 전자책 리더</h1>
<p align="center">외국어 책을 읽으며 구절이나 장 전체를 AI로 번역하고, 책에 대해 질문한 뒤 답변의 인용을 눌러 원문을 확인하세요. 데스크톱에서는 로컬 OCR로 스캔한 PDF나 책 사진을 화면에 맞게 글이 재배치되는 EPUB으로 변환할 수 있습니다.</p>
<p align="center"><strong>Windows PC와 macOS(Apple Silicon)에서 로컬 AI를 사용하세요.</strong> Unsloth Studio에 Qwen4-35B-A3B 같은 지원 모델을 로드해 Glossa에서 책을 번역하고 질문할 수 있습니다. <a href="#unsloth-studio로-로컬-모델-사용하기">설정 방법</a></p>
<p align="center">
  <a href="#glossa-설치"><strong>한 줄로 설치</strong></a>
  &nbsp; · &nbsp; <a href="#로컬-데모-실행">로컬 데모 실행</a>
  &nbsp; · &nbsp; <a href="#책을-읽으면서-쓰는-ai">독서에 쓰는 AI</a>
  &nbsp; · &nbsp; <a href="#플랫폼별-기능">지원 플랫폼</a>
  &nbsp; · &nbsp; <a href="https://github.com/andyxai/glossa/tree/source/0.2.0">소스 코드</a>
</p>
<p align="center" dir="ltr">
  <a href="README.md" lang="en">English</a> · <a href="README.zh-CN.md" lang="zh-CN">简体中文</a> · <a href="README.zh-TW.md" lang="zh-TW">繁體中文</a> · <a href="README.ja.md" lang="ja">日本語</a> · <strong lang="ko">한국어</strong> · <a href="README.ar.md" lang="ar" dir="rtl">العربية</a> · <a href="README.es.md" lang="es">Español</a> · <a href="README.pt-BR.md" lang="pt-BR">Português do Brasil</a>
</p>

[![데스크톱 Glossa의 이상한 나라의 앨리스 첫 장과 원문으로 이동하는 인용이 포함된 예시 답변](assets/demo-reader.webp)](assets/demo-reader.webp)

“앨리스는 왜 흰 토끼를 따라갔을까요?”에 대한 예시 답변입니다. 데스크톱 앱에서 인용을 누르면 1장의 해당 구절이 열립니다.

## 책을 읽으면서 쓰는 AI

- **읽던 페이지에서 번역하기.** 선택한 구절을 번역하거나 읽기 도구 모음에서 장 전체를 번역합니다. 저장한 번역은 기기에서 다시 열 수 있습니다. 데스크톱에서는 책 한 권을 장별로 순서대로 번역할 수도 있습니다.
- **책에 질문하고 인용에서 원문 열기.** “저자는 어디에서 이 생각을 설명하나요?”라고 물으면 관련 구절을 찾습니다. 인용을 누르면 해당 원문이 열립니다. 데스크톱에서는 서재의 여러 책과 하이라이트, 메모를 함께 검색할 수 있습니다.
- **읽은 장을 복습 자료로 만들기.** 데스크톱에서 구절의 요점을 정리하고, 장을 바탕으로 출처가 있는 노트와 개념 지도, 연습 문제를 만들 수 있습니다. 자기 말로 설명한 뒤 피드백을 받고 FSRS로 다음 복습을 예약할 수 있습니다.

[![데스크톱 읽기 화면에서 이상한 나라의 앨리스 영어 문단 아래에 태국어 번역을 표시한 모습](assets/demo-ai-translation.webp)](assets/demo-ai-translation.webp)

《이상한 나라의 앨리스》의 한 장에서 각 영어 문단 아래에 태국어 번역을 표시한 화면입니다. 번역은 데모용 응답입니다.

[![Glossa 데스크톱 장별 퀴즈에서 답안 제출 후 해설과 원문 링크가 표시된 화면](assets/demo-ai-quiz.webp)](assets/demo-ai-quiz.webp)

장별 퀴즈 예시입니다. 답안을 제출하면 해설을 읽고 근거가 되는 구절을 열 수 있습니다. 화면은 중국어 간체 인터페이스입니다.

## 스캔한 PDF를 EPUB으로 변환

데스크톱에서 로컬 OCR로 스캔한 PDF나 책 사진의 글자를 인식하고, 원본과 대조해 교정한 뒤 EPUB, Markdown 또는 리플로우 PDF로 내보낼 수 있습니다. 처음 OCR을 실행할 때 모델과 실행에 필요한 구성 요소를 내려받을 수 있습니다. 리플로우 PDF 내보내기에는 Calibre가 필요합니다.

## Glossa 설치

저장소를 복제할 필요 없이 설치할 수 있습니다. macOS와 Linux에서는 터미널을, Windows에서는 Git Bash를 열고 아래 한 줄을 실행하세요.

```bash
glossa_install=$(curl -fsSL https://raw.githubusercontent.com/andyxai/glossa/main/install.sh) && bash -c "$glossa_install"
```

스크립트는 고정 버전 `v0.2.0-rc.1`의 설치 파일을 내려받아 SHA-256 체크섬을 검증한 후 설치합니다. Node.js와 Rust는 필요 없습니다. Apple Silicon 또는 Intel Mac(`~/Applications/Glossa.app`), Windows x64(현재 사용자용 NSIS 설치 프로그램), Debian 또는 Ubuntu의 x64 및 ARM64(APT로 설치하며 `sudo`가 필요할 수 있음)를 지원합니다.

이 릴리스 후보의 macOS 패키지는 Apple 공증을 받지 않았으며, Windows 설치 파일에는 서명이 없습니다. Android APK와 Chrome ZIP은 직접 내려받을 수 있습니다. [Glossa v0.2.0-rc.1](https://github.com/andyxai/glossa/releases/tag/v0.2.0-rc.1) · [모든 릴리스](https://github.com/andyxai/glossa/releases)

이미 저장소를 복제했다면 루트 디렉터리에서 `bash ./install.sh`를 실행해 같은 릴리스를 설치할 수 있습니다. 현재 체크아웃한 소스에서 데스크톱 앱을 빌드하고 설치하려면 `bash ./install.sh --source`를 실행하세요. 소스에서 빌드하려면 Node.js 24 이상, 안정 버전의 Rust, 플랫폼별 Tauri 빌드 환경이 필요합니다.

## 로컬 데모 실행

Node.js 24 이상과 Python 3을 준비한 뒤 터미널에서 실행하세요.

```bash
git clone https://github.com/andyxai/glossa.git
cd glossa
npm ci
npm run demo
```

브라우저에서 <http://127.0.0.1:4173>을 열면 샘플 도서에서 텍스트를 선택하고 번역과 도우미의 화면을 살펴볼 수 있습니다. 미리 보기는 모의 백엔드를 사용하며 계정이나 API 키가 필요하지 않습니다.

Chrome 확장 프로그램은 `npm run build:chrome`으로 빌드한 뒤 `chrome://extensions`에서 개발자 모드를 켜고 `apps/chrome/dist` 폴더를 로드합니다. 데스크톱과 Android 앱을 빌드하려면 [개발 가이드(중국어 간체)](https://github.com/andyxai/glossa/blob/main/docs/DEVELOPMENT.md)를 참고하세요.

## AI 설정

**설정 → AI 및 모델**을 엽니다. 어시스턴트 입력창 옆의 **AI 및 모델**에서도 열 수 있습니다. 데스크톱에서는 질문, 번역, 요점 정리에 사용할 모델이나 CLI를 작업별로 지정할 수 있습니다. Android에서는 설정한 온라인 모델로 번역하고 책에 대해 질문할 수 있습니다.

1. **온라인 LLM API · 데스크톱 및 Android.** 제공업체 추가에서 Anthropic이나 Gemini 프리셋을 고르거나 OpenAI 호환 서비스의 API 유형과 Base URL을 입력합니다. 모델 ID와 API 키를 입력해 추가한 뒤, 어시스턴트의 기본 제공업체로 선택하고 AI 설정을 저장합니다.
2. **로컬 모델 · 데스크톱.** Ollama 모델을 내려받거나 설치된 모델에 연결합니다. Studio 모델을 연결하려면 [Unsloth Studio 설정 방법](#unsloth-studio로-로컬-모델-사용하기)을 참고하세요. 온라인 AI 호출을 끄면 Glossa는 로컬 모델만 사용합니다.
3. **CLI · 데스크톱.** 터미널에서 Codex, Claude Code, Qwen Code 또는 Qoder를 설치하고 로그인합니다. CLI 설정에서 다시 검색하거나 실행 파일을 직접 선택합니다. 책에서 구절을 선택하고 어시스턴트에서 이번에 사용할 CLI를 고른 뒤 전송 미리보기를 확인합니다. Glossa는 질문과 전송을 승인한 구절을 전달하고, CLI는 자신의 계정과 온라인 서비스로 추론합니다.

[![작업별 기본 AI 소스와 감지된 Codex CLI가 표시되는 데스크톱 설정](assets/demo-ai-setup.webp)](assets/demo-ai-setup.webp)

**책에서 사용해 보세요.** 어시스턴트로 질문하고, 텍스트를 선택해 번역하거나 요점을 정리하고, 읽기 도구 모음에서 장을 번역할 수 있습니다. 데스크톱에서 책 전체나 서재를 검색하려면 기본 AI 서비스를 사용하세요. 특정 온라인 모델이나 CLI로 선택한 구절을 다루려면 이번 요청의 소스를 바꾸세요. 기본 제공업체로 서재에 질문하고 Ollama로 번역하고 Codex로 요점을 정리하도록 작업별 기본값을 지정할 수 있습니다.

### Unsloth Studio로 로컬 모델 사용하기

1. Windows PC나 Apple Silicon 탑재 Mac에서 Unsloth Studio를 실행해 모델을 내려받아 로드합니다. 예를 들어 Qwen4-35B-A3B를 사용하려면 기기의 메모리와 GPU에 맞는 양자화 버전을 고르세요. [Unsloth Qwen4 가이드](https://unsloth.ai/docs/models/qwen4)
2. Glossa의 **설정 → AI 및 모델 → 로컬 모델 → Unsloth Studio**에서 **Unsloth 구성**을 엽니다. Studio가 제공하는 모델 ID를 **모델**에 입력하고 **추가**를 누릅니다.
3. 추가된 제공업체의 설정에 Studio에서 발급한 API 키를 붙여넣고 **API 키 저장**을 누릅니다. 이어서 **기본값으로 설정**과 **AI 설정 저장**을 누릅니다. [Studio API 키 설정](https://unsloth.ai/docs/basics/api)

## 여러 언어의 책을 원래 조판대로 읽기

- **본문 방향과 조판.** 일본어 EPUB에 세로쓰기와 후리가나가 지정되어 있으면 그대로 표시합니다. 아랍어처럼 오른쪽에서 왼쪽으로 읽는 책은 지원하는 형식과 책의 설정에 따라 본문과 페이지 넘김 방향에 이를 반영합니다.
- **화면 언어와 번역 대상 언어.** 화면은 한국어, 일본어, 아랍어, 스페인어, 브라질 포르투갈어, 영어, 중국어 간체·번체까지 8개 언어를 지원합니다. 아랍어 화면은 오른쪽에서 왼쪽으로 배치됩니다. 번역 대상 언어는 책별로 고를 수 있으며 태국어도 선택할 수 있습니다. 실제로 번역할 수 있는 언어와 번역 품질은 설정한 모델에 따라 달라집니다.
- **오프라인 사전과 번역 용어집.** 표준 데스크톱 및 Android 패키지에는 영어 WordNet과 중국어·영어 CC-CEDICT가 포함됩니다. 데스크톱에서는 다른 언어를 지원하는 사전 플러그인을 추가할 수 있습니다. 번역 용어집에는 인명이나 전문 용어의 번역을 등록해 일관되게 사용할 수 있습니다.

<p align="center" dir="ltr">
  <a href="assets/demo-japanese.webp"><img src="assets/demo-japanese.webp" width="49%" alt="Glossa Chrome 확장 프로그램에서 발음 표기와 세로쓰기로 읽는 일본어 EPUB"></a>
  <a href="assets/demo-library.webp"><img src="assets/demo-library.webp" width="49%" alt="영어, 일본어, 스페인어 EPUB이 있는 Glossa Chrome 확장 프로그램의 서재"></a>
</p>

Glossa Chrome 확장 프로그램의 발음 표기가 있는 일본어 세로쓰기와 세 언어의 샘플 서재.

**샘플 도서** · [이상한 나라의 앨리스](https://www.gutenberg.org/ebooks/11) · [은하철도의 밤](https://www.aozora.gr.jp/cards/000081/card456.html) · [돈키호테](https://www.gutenberg.org/ebooks/2000) · [존 테니얼의 흰 토끼 삽화](https://commons.wikimedia.org/wiki/File:Alice-white-rabbit.jpg)

## 플러그인을 중심으로 설계한 데스크톱 앱

가져오기, 파일 형식, 본문 조판, 학습, 내보내기 기능은 매니페스트에 등록된 제공자를 호스트가 기능별로 호출하는 구조입니다. 형식별 읽기 엔진(`reader.format`)과 로컬 OCR(`document.ocr`)에는 내장 제공자를 사용합니다.

공개 Plugin SDK로 사전 검색(`action.lookup`), 연습 문제 생성(`action.quiz`), 내보내기 형식(`export.target`)을 확장할 수 있습니다. 읽기 테마와 설정 패널도 추가할 수 있습니다. 외부 플러그인의 실행 코드는 격리된 iframe에서 작동하며 호스트가 권한을 확인합니다. [플러그인 개발 가이드(중국어 간체)](https://github.com/andyxai/glossa/blob/main/docs/PLUGIN_DEVELOPER_GUIDE.md) · [SDK 예제](https://github.com/andyxai/glossa/blob/main/examples/sdk-sample/README.md)

## 플랫폼별 기능

| 기능 | 데스크톱 앱 | Android 앱 | Chrome 확장 프로그램 |
| --- | --- | --- | --- |
| 파일 가져오기와 오프라인 읽기 | EPUB, PDF, TXT, Markdown, HTML, DOCX 및 지원하는 전자책·만화 형식 | EPUB, PDF 및 기타 지원 로컬 형식 | EPUB, PDF |
| 읽기 도구 | 폴더 검색, 북마크, 하이라이트, 메모, 진행률 | 폴더 검색, 북마크, 하이라이트, 메모, 진행률 | 목차, 북마크, 진행률 |
| 오프라인 사전 | 표준 패키지에 WordNet 및 CC-CEDICT 포함 | 표준 패키지에 WordNet 및 CC-CEDICT 포함 | — |
| 번역과 책에 대한 질의응답 | 설정한 온라인 서비스, 지원 로컬 모델 또는 CLI | 설정한 온라인 서비스 | — |
| 스캔한 책 변환 | 로컬 OCR, 원본 대조 및 교정, EPUB·Markdown·리플로우 PDF 내보내기 | — | — |
| 학습 도구 | 장별 메모, 지식 페이지, 개념 그래프, 연습 문제, 파인만 방식 설명 연습, FSRS 복습 | — | — |

책, 메모, 진행률은 기기에 저장되고 Chrome은 현재 브라우저 프로필을 사용합니다. 전자책을 읽거나 기본 사전을 쓸 때는 AI 설정이 필요 없습니다. 온라인 AI를 이용할 때는 선택한 대목과 질문, 관련 검색 결과가 해당 서비스에 전송될 수 있습니다. 데스크톱 CLI 도구에는 각 도구의 데이터 처리 설정이 적용됩니다.

## 구성

```mermaid
flowchart LR
    A["책 또는 문서 가져오기"] --> B["리더: 렌더링, 이동, 원문 위치"]
    B --> C["로컬 서재: 하이라이트, 메모, 진행률"]
    B --> D["네이티브 앱: 사전, 번역, 인용을 포함한 질의응답"]
    C --> E["데스크톱: 장별 지식, 연습, 복습"]
    D --> B
    E --> B
```

- **읽기 엔진**은 형식에 맞는 처리기를 선택하고 북마크, 하이라이트, 인용에 원문 위치를 제공합니다. EPUB과 PDF는 Foliate JS와 PDF.js로 렌더링합니다.
- **네이티브 앱**은 React로 인터페이스를 그리고 Tauri와 Rust로 시스템에 접근합니다. 서재, 주석, 학습 기록은 SQLite에 저장합니다.
- **지식과 AI**는 지정한 범위에서 원문을 검색하고 게이트웨이를 통해 선택한 서비스에 요청합니다. 데스크톱 학습 도구는 장 기록과 원문 위치를 활용합니다.
- **Chrome 확장 프로그램**은 Manifest V3와 공용 읽기 엔진을 사용하며 IndexedDB에 책, 북마크, 진행률을 저장합니다.

## 문서

- [문서 목록(중국어·영어)](https://github.com/andyxai/glossa/blob/main/docs/README.md) · [기여 안내(영어)](https://github.com/andyxai/glossa/blob/main/CONTRIBUTING.md)
- [AI 어시스턴트용 개요](https://github.com/andyxai/glossa/blob/main/llms.txt) · [AI 어시스턴트용 설정 및 문제 해결 가이드](https://github.com/andyxai/glossa/blob/main/docs/AI_ASSISTANT_GUIDE.md)

## 라이선스

Glossa는 AGPL-3.0-only로 제공됩니다. 배포된 빌드와 대응하는 소스 코드의 위치는 릴리스 노트에 표시되며, 서드파티 구성 요소의 고지는 유지됩니다.
