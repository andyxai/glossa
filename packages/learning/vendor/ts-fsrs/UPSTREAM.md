# ts-fsrs（vendor）

- 上游：https://github.com/open-spaced-repetition/ts-fsrs
- 版本：5.2.1（npm 包 `ts-fsrs@5.2.1`）
- 许可：MIT，见同目录 `LICENSE`
- 引入日期：2026-11-06
- 文件：`index.mjs`（上游 `dist/index.mjs` 原样）、`index.d.mts`（上游 `dist/index.d.ts` 改名）

## 为什么 vendor

1. 复习调度是学习闭环的核心，必须固定算法版本，升级可重放。
2. 上游 v6 引入 `@open-spaced-repetition/srs-kit` 运行时依赖；v5.2.1 是零依赖单文件，适合仓内自包含。
3. 不做运行期 npm 安装，避免插件/离线场景缺依赖。

## 修改约定

- 不直接改 `index.mjs`。需要行为差异时在 `src/review/fsrs.ts` 适配层包一层。
- 升级上游时整文件替换，并更新本文件与 `REVIEW_PARAMS_VERSION`。
