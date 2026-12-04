<p align="center">
  <img src="assets/glossa.png" width="92" height="92" alt="">
</p>
<h1 align="center">Glossa</h1>
<p align="center"><strong>읽기와 학습을 위한 로컬 우선 EPUB·PDF 리더</strong></p>
<p align="center">
  <a href="https://github.com/andyxai/glossa/releases"><kbd><strong>↓ Glossa 다운로드</strong></kbd></a>
  &nbsp; · &nbsp; <a href="#플랫폼별-기능">기능</a>
  &nbsp; · &nbsp; <a href="#구성">구성</a>
</p>
<p align="center" dir="ltr">
  <a href="README.md" lang="en">English</a> · <a href="README.zh-CN.md" lang="zh-CN">简体中文</a> · <a href="README.zh-TW.md" lang="zh-TW">繁體中文</a> · <a href="README.ja.md" lang="ja">日本語</a> · <strong lang="ko">한국어</strong> · <a href="README.ar.md" lang="ar" dir="rtl">العربية</a> · <a href="README.es.md" lang="es">Español</a> · <a href="README.pt-BR.md" lang="pt-BR">Português do Brasil</a>
</p>

Glossa에서 전자책을 가져와 오프라인으로 읽고 하이라이트와 메모를 저장할 수 있습니다. 어려운 구절을 선택해 단어를 찾거나 번역하고, 책에 대해 질문한 뒤 인용을 눌러 원문을 확인할 수 있습니다. 데스크톱에서는 장별 내용을 학습 노트와 연습 문제로 정리하고 FSRS로 간격을 두고 복습할 수 있습니다.

## 다운로드와 설치

[GitHub Releases](https://github.com/andyxai/glossa/releases)에서 운영체제와 아키텍처에 맞는 파일을 선택하세요. 각 릴리스에 검증한 플랫폼이 표시되며 파일마다 SHA-256 값을 확인할 수 있습니다. 시험판에는 서명이나 업그레이드 제한이 있을 수 있습니다.

| 플랫폼 | 설치 방법 |
| --- | --- |
| macOS | Apple Silicon 또는 Intel용 DMG를 열고 Glossa를 응용 프로그램 폴더로 옮깁니다. |
| Windows | 해당 아키텍처용 MSI 또는 EXE가 있으면 다운로드하여 실행합니다. |
| Linux | 배포판과 아키텍처에 맞는 DEB, RPM 또는 AppImage를 선택합니다. |
| Android | 기기에 맞는 APK를 받습니다. APK를 연 앱에 설치를 허용해야 할 수 있습니다. |
| 데스크톱 Chrome | ZIP을 풀고 `chrome://extensions`에서 개발자 모드를 켭니다. «압축해제된 확장 프로그램을 로드합니다»에서 폴더를 선택한 뒤 확장 프로그램 메뉴에서 Glossa를 엽니다. |

## 플랫폼별 기능

| 기능 | 데스크톱 앱 | Android 앱 | Chrome 확장 프로그램 |
| --- | --- | --- | --- |
| 파일 가져오기와 오프라인 읽기 | EPUB, PDF, TXT, Markdown, HTML, DOCX 및 지원하는 전자책·만화 형식 | EPUB, PDF 및 기타 지원 로컬 형식 | EPUB, PDF |
| 읽기 도구 | 폴더 검색, 북마크, 하이라이트, 메모, 진행률 | 폴더 검색, 북마크, 하이라이트, 메모, 진행률 | 목차, 북마크, 진행률 |
| 오프라인 사전 | 표준 패키지에 WordNet 및 CC-CEDICT 포함 | 표준 패키지에 WordNet 및 CC-CEDICT 포함 | — |
| 번역과 책에 대한 질의응답 | 설정한 온라인 서비스, 지원 로컬 모델 또는 CLI | 설정한 온라인 서비스 | — |
| 학습 도구 | 장별 메모, 지식 페이지, 개념 그래프, 연습 문제, 파인만 방식 설명 연습, FSRS 복습 | — | — |

인터페이스는 8개 언어를 지원합니다. 기본적으로 기기나 브라우저 언어를 따르고 지원하지 않는 언어에서는 영어를 사용합니다. 직접 언어를 선택할 수도 있습니다. 책, 메모, 진행률은 기기에 저장되고 Chrome은 현재 브라우저 프로필을 사용합니다. 온라인 AI를 이용할 때는 선택한 대목과 질문, 관련 검색 결과가 해당 서비스에 전송될 수 있습니다. 데스크톱 CLI 도구에는 각 도구의 데이터 처리 설정이 적용됩니다.

## 비슷한 프로젝트와의 차이

| 프로젝트 | 주요 사용 사례 |
| --- | --- |
| [calibre](https://www.calibre-ebook.com/about) | 전자책 컬렉션과 메타데이터 관리, 형식 변환, 전자책 기기로 전송. |
| [KOReader](https://koreader.rocks/doc/topics/README.md.html) | 전자잉크 기기에서 여러 형식을 읽고 고정 레이아웃과 리플로우를 조절. |
| [Readest](https://readest.com/docs) | 여러 기기에서 읽기, 나란히 보기, 읽어 주기, 번역, 사전과 동기화. |
| **Glossa** | 읽는 중 인용을 따라 근거를 확인하고, 데스크톱에서 장별 내용을 노트와 연습 문제 및 복습 자료로 구성. |

교과서의 정의를 표시한 다음 앞 장의 개념과 어떤 관계인지 질문하고, 인용된 구절을 열어 확인할 수 있습니다. 나중에 같은 내용을 복습할 때 다시 원문으로 돌아갈 수 있습니다.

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
- **데스크톱 플러그인**은 매니페스트와 호스트 인터페이스로 기능에 연결됩니다. 외부 패널은 샌드박스 iframe에서 실행되며 호스트가 권한을 검사합니다.
- **Chrome 확장 프로그램**은 Manifest V3와 공용 읽기 엔진을 사용하며 IndexedDB에 책, 북마크, 진행률을 저장합니다.

## 라이선스

Glossa는 AGPL-3.0-only로 제공됩니다. 배포된 빌드와 대응하는 소스 코드의 위치는 릴리스 노트에 표시되며, 서드파티 구성 요소의 고지는 유지됩니다.
