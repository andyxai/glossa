# Glossa — AI 번역을 지원하는 로컬 우선 EPUB·PDF 리더

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [العربية](README.ar.md) · [Español](README.es.md) · [Português (Brasil)](README.pt-BR.md)

Glossa는 데스크톱과 Android에서 쓰는 오픈소스 전자책 리더이자 학습 앱입니다. 갖고 있는 책을 가져와 읽으면서 구절을 번역하고 본문에 대해 질문할 수 있습니다. 답변에 인용이 있으면 리더에서 해당 구절을 열어 확인할 수 있습니다. 데스크톱에서는 장별로 노트와 연습 문제를 만들어 간격 반복 학습에 활용할 수 있습니다.

## Glossa로 할 수 있는 일

- **내 책을 가져와 읽고 주석 달기.** EPUB, PDF, TXT, Markdown, HTML, DOCX, MOBI/AZW/AZW3, FB2/FBZ, CBZ를 지원합니다. 폴더를 검색해 책을 찾고 책갈피, 주석, 읽던 위치를 저장할 수 있습니다. 세로쓰기와 오른쪽에서 왼쪽으로 읽기 같은 보기 옵션은 파일 형식에 따라 다릅니다.
- **리더에서 번역하고 AI 답변을 원문과 대조하기.** 선택한 구절이나 장 전체를 번역하고 책의 내용에 대해 질문할 수 있습니다. 어시스턴트는 관련 구절을 찾아 원문으로 바로 이동할 수 있는 링크를 제공할 수 있습니다.
- **데스크톱에서 공부하기.** 장별 노트, 위키 페이지, 개체 관계 그래프를 만들 수 있습니다. 연습 문제를 생성하고, 파인만 학습법으로 개념을 자신의 말로 설명하고, FSRS로 간격 반복 복습 일정을 잡을 수 있습니다.
- **오프라인으로 읽고 AI 서비스 직접 선택하기.** 책, 읽기 진행률, 주석은 기기에 저장됩니다. 사전 데이터를 설치하면 WordNet과 CC-CEDICT를 오프라인에서 쓸 수 있습니다. 데스크톱은 온라인 서비스, 로컬 추론, CLI 도구를 지원합니다. Android의 번역과 질의응답에는 온라인 AI가 사용됩니다.

AI는 선택 사항입니다. 온라인 서비스를 사용하면 선택한 본문, 질문, 책이나 노트에서 검색한 맥락이 요청에 포함될 수 있습니다. 데스크톱 CLI 도구는 각 도구의 데이터 처리 설정을 따릅니다. 자세한 내용은 [플랫폼 설정](apps/desktop/platform-profiles.json)과 [보안 정책(영어)](SECURITY.md)을 참고하세요.

## 브라우저 데모 체험하기

**Node.js 24 이상**과 **Python 3**를 준비하고 저장소의 최상위 디렉터리에서 실행하세요.

```bash
npm ci
npm run demo
```

<http://127.0.0.1:4173>을 여세요. 데모는 예제 책과 모의 백엔드 응답을 사용합니다. 계정이나 API 키 없이 목차, 텍스트 선택, 번역 화면을 체험할 수 있습니다. Ctrl+C로 서버를 종료합니다.

## 설치 또는 소스에서 빌드

Glossa는 릴리스 후보 단계입니다. 공개된 다운로드는 [GitHub Releases](https://github.com/andyxai/glossa/releases)에서, 최신 패키지 및 실제 기기 검증 현황은 [릴리스 노트 목록(중국어 간체)](docs/releases/README.md)에서 확인하세요.

`npm run dev`로 네이티브 데스크톱 앱을 실행하고 `npm run build`로 데스크톱 패키지를 빌드할 수 있습니다. macOS, Windows, Linux, Android의 요구 사항과 패키징 방법은 [개발 가이드(중국어 간체)](docs/DEVELOPMENT.md)에 있습니다.

## 문서와 기여

- [문서 목록(중국어·영어)](docs/README.md)
- [기여 가이드(영어)](CONTRIBUTING.md) · [국제화 가이드(영어)](docs/INTERNATIONALIZATION.md)
- [아키텍처(중국어 간체)](docs/ARCHITECTURE.md) · [플러그인 개발 가이드(중국어 간체)](docs/PLUGIN_DEVELOPER_GUIDE.md) · [공개 SDK 예제](examples/sdk-sample/README.md)

데스크톱 플러그인 SDK로 테마, 단어 검색 제공자, 설정 패널 등을 추가할 수 있습니다. 실행 가능한 타사 플러그인은 샌드박스로 격리된 iframe에서 실행되며 호스트가 권한을 확인합니다. 자세한 내용은 [플러그인 아키텍처(중국어 간체)](docs/PLUGIN_ARCHITECTURE.md)를 참고하세요.

Glossa는 [AGPL-3.0-only](LICENSE), 공개 플러그인 API는 [MIT](packages/plugin-api/LICENSE)로 배포됩니다. [플러그인 링크 예외](LICENSE-EXCEPTION)와 [타사 고지](NOTICE)도 참고하세요.
