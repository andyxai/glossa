# Internationalization (i18n)

Glossa ships with eight interface languages. This page describes how the catalogs work and how to add or improve a translation. For the market rollout, translation-provider defaults and Play distribution plan, see [Localization and market design](project/LOCALIZATION_AND_MARKET_DESIGN.md) — that document describes goals, not verified shipping behavior.

## Bundled UI languages

| Tag | Language | Notes |
|---|---|---|
| `zh-Hans` | 简体中文 | Source language; message keys are the Simplified Chinese strings themselves |
| `zh-Hant` | 繁體中文 | Region matching: `TW`, `HK`, `MO` |
| `en` | English | Global fallback when a device locale has no catalog |
| `ja` | 日本語 | — |
| `ko` | 한국어 | — |
| `ar` | العربية | RTL interface; Modern Standard Arabic, `zero/one/two/few/many/other` plurals |
| `es` | Español | Shared generic Spanish (`es-ES`, `es-MX`, `es-419`) |
| `pt-BR` | Português (Brasil) | A `pt-PT` system locale defaults to English. To use Brazilian Portuguese, select it in Settings. |

Desktop and Android share the same interface catalogs. English is the default and fallback. Before rendering the first screen, the app reads the device's primary language and uses the matching bundled catalog when available. A language explicitly chosen in Settings takes priority and is stored locally. Selecting System restores automatic matching. Book text retains its own language and direction.

## Where things live

| Concern | File |
|---|---|
| Catalog registration, native labels, format settings | `apps/desktop/src/lib/i18n/locales.ts` |
| Per-language message files | `apps/desktop/src/lib/i18n/{en,ja,ko,ar,es,pt-BR,zh-Hant}.ts` (`zh-Hans` uses the keys directly) |
| Catalog lookup and `t()` | `apps/desktop/src/lib/i18n/catalog.ts` and `apps/desktop/src/lib/i18n/index.tsx` |
| Locale matching and the language picker | `apps/desktop/src/lib/language.ts`, `apps/desktop/src/lib/language-settings.ts`, `apps/desktop/src/components/settings/language.tsx` |
| Content languages (translation output, book language) | `packages/core/src/language.ts` |
| Catalog and matching tests | `apps/desktop/src/lib/i18n.test.ts`, `apps/desktop/src/lib/language.test.ts` |
| README translations | `README.md` and `README.{zh-CN,zh-TW,ja,ko,ar,es,pt-BR}.md` at the repository root |

## Adding or improving a translation

1. Use `t('简体中文原文')` in the UI. Do not introduce English or identifier-style keys; the Simplified Chinese string is the key.
2. Add or edit the corresponding catalog file. Keep placeholders such as `{count}` exactly as they appear in the source string.
3. For plural messages, provide the forms required by the target language via `Intl.PluralRules`. `PluralForms` always needs `other`; Arabic also uses `zero`, `one`, `two`, `few` and `many`.
4. Use `Intl.NumberFormat` and `Intl.DateTimeFormat` for visible numbers and dates. Do not localize cache keys, export protocols, file paths or API keys.
5. Register a new language in `locales.ts` with its tag, native label, separators, numbering system and any date formatter. Update `LANGUAGE_LIST` in `packages/core/src/language.ts` if the language is also a translation-output target.
6. Add tests for key coverage, placeholders, plural branches and device-tag matching. Run `npm test` and `npm run check` before submitting.
7. Update all eight README language files when a shared product claim, platform limit, privacy statement, command or link changes. Review each language for natural wording and the same meaning. Keep per-version verification in the [release notes](releases/README.md).

Do not add a partially translated catalog just to make a locale selectable: automatic mode falls back to English only when no catalog exists.

## RTL and mixed direction

The shell follows the root `dir` attribute. Use CSS logical properties for spacing, borders and alignment, and mirror directional icons such as back and expand. The reader uses the book's own language and direction; translation containers set their target `lang` and `dir` explicitly, including left-to-right text inside an Arabic interface. Use `dir="auto"` for free-form input whose language is unknown and bidi isolation for mixed snippets such as titles, URLs and page numbers.

Verify Arabic on a narrow screen with large text, with an LTR book, and with LTR translations. Android needs `supportsRtl` and checks on edge-to-edge gestures, popovers, focus order and screen-reader order.

## Plugin translations

New plugin packages must declare `i18n.v1` and include at least an English catalog. The packing script validates the catalog directories and message parameters. See the [plugin developer guide](PLUGIN_DEVELOPER_GUIDE.md#59-界面本地化协议-i18nv1) and the [release policy](releases/README.md#多语言验收).

## Verification

```bash
npm test                 # catalog and language-matching unit tests
npm run check            # repository, format, type, boundary, unit and UI checks
npm run test:ui          # browser scenarios and UI metric baseline
```

Automated catalog tests check keys, placeholders, plural branches and locale tags. They do not replace native-speaker review, RTL inspection on a real device, or checking the same country with several system languages. See the [test plan](releases/TEST_PLAN.md) for the P0 language cases used at release time.
