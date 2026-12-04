# foliate-js（vendored）

- 上游：https://github.com/johnfactotum/foliate-js
- 提交：`67b6676d3f936c5edea91d4d903385ef39dd25c0`（2026-04-08）
- 许可：MIT，见同目录 `LICENSE`
- 引入方式：整目录拷贝，不做构建；由 `packages/reader/src/index.ts` 直接以 ESM 引入 `view.js`。

## 保留内容

阅读所需模块：`view.js`、`paginator.js`、`fixed-layout.js`、`epub.js`、`epubcfi.js`、`mobi.js`、`fb2.js`、`comic-book.js`、`pdf.js`、`search.js`、`overlayer.js`、`progress.js`、`dict.js`、`footnotes.js`、`quote-image.js`、`text-walker.js`、`tts.js`、`uri-template.js`、`opds.js`、`ui/`、`vendor/`、`reader.html`、`reader.js`。

## 删除内容

上游的 `test/`、`rollup.config.js`、`package-lock.json`、`eslint.config.js`。PDF.js 的主模块和 worker 由锁定的 npm 依赖供应。

## PDF 运行期资源

- 来源：pdf.js **v5.5.207**（与上游 foliate-js 的 `pdfjs-dist` 版本一致），Apache-2.0。
- 主模块和 worker 都使用 `pdfjs-dist/legacy/build`，以支持旧版 Android WebView。Vite 打包主模块并用 `?url` 发出同版本的 worker。
- 其余静态资源位于 `apps/desktop/public/pdfjs/`，Vite 原样拷到 `dist/` 根。
  - `cmaps/`（.bcmap）、`standard_fonts/`（含 `LICENSE_FOXIT`、`LICENSE_LIBERATION`）
  - `text_layer_builder.css`、`annotation_layer_builder.css`
  - `LICENSE-pdfjs.txt`（pdf.js 的 Apache-2.0 许可原文）
- 不拷贝 `*.map` 源映射，避免 public 体积翻倍。

## 本地修改

- `epub.js` 的元数据分组使用兼容旧 Android WebView 的迭代实现，保留原有分组键和值。
- `view.js` 在 WebView 无法解压 `deflate-raw` 时，按需加载 `fflate` 并以流式方式解压 EPUB、CBZ 和压缩 FB2。新版运行时使用 zip.js 的原生解压路径。
- `epub.js`、`epubcfi.js` 和 `mobi.js` 使用旧版 WebView 支持的数组下标和正则替换。`footnotes.js` 清空脚注 iframe 时使用通用 DOM API。
- `paginator.js` 在章节 iframe 卸载后跳过迟到的布局和字体回调，销毁视图时解除尺寸监听。
- `paginator.js` 触控手势状态机改造（借鉴 Readest fork `readest/foliate-js@e914a72` 的采样方案）：释放速度改用 90ms 滑动窗采样、抬手前停顿 >80ms 归零（纯函数在 `packages/reader/src/touch-gesture.ts`，vendor 直接 import）；补 `touchcancel` 归位；非折叠选区存在时让位原生划词；`defaultPrevented` 时让位宿主认领的手势（边缘亮度）；纯点按/未跟手不再触发吸附；未达翻页阈值（距离 <10px 且速度为零）以零速度吸附回原页，不留像素错位；多指落下不重置坐标原点。宿主在 `packages/reader/src/index.ts` 设 `animated` 属性启用吸附/翻页缓动。
- `paginator.js` 可选翻页动画（参考 Apple Books 的模式与时长）：新增 `page-turn` 属性（`fade`/`cover`/`curl`），与 `animated` 组合出五种方案（无动画/滑动/淡化/覆盖/仿真卷曲）。纯函数（模式归一、几何、时长表）在 `packages/reader/src/page-turn.ts`，vendor 直接 import。实现为快照叠层：翻页前把当前章节 iframe 的 `documentElement.outerHTML` 克隆进 `sandbox="allow-same-origin"` 的 blob: 快照 iframe（不执行书内脚本，CSP `frame-src blob:` 已放行），旧页快照做淡化/覆盖/3D 折页（刚性折页 + 纸背 + 动态明暗 + 投影，非软网格卷曲），新页在其下实时渲染；跨章节翻页同样走快照避免白闪，`animated` 的跨章滑动升级为走马灯。系统 `prefers-reduced-motion`、滚动模式、`document.hidden` 时自动直切；动画期间锁定导航并让位手势，`render()`/`destroy()` 会取消在途动画；`#turnPage` 改为 try/finally 释放导航锁（修复上游异常时锁泄漏）。宿主接线在 `apps/desktop/src/components/Reader.tsx`（`reader.typography.pageTurn` 设置）。
- `pdf.js` 恢复为上游完整 PDF 适配器（原先的一期桩已移除）。
- `pdf.js`：`book.rendition` 增加 `spread: 'none'`，PDF 默认单页排版（上游不指定 spread，横屏会按跨页排版，翻页一次跳两页且首屏半屏留白）。后续若做单页/双页切换，由宿主覆盖该值。
- `pdf.js` 的 `pdfjsPath` 用于定位 cMaps、字体和 CSS。宿主（`packages/reader/src/pdf.ts`）在导入前将 `globalThis.__GLOSSA_PDFJS_BASE__` 设为 `new URL('pdfjs/', document.baseURI).href`，让这些资源在 `dist/assets` 模块和移动端 WebView 中都能访问。
- `pdf.js` 在首次渲染页面时加载图层样式，失败后允许重试。PDF iframe 使用通用 DOM API 更新画布。
- `view.js` 的 `search(opts)` 支持 `opts.matcherFactory`（签名同上游 `searchMatcher(textWalker, opts)`），宿主据此注入正则 / 邻近词命中；未传时仍走上游 `search.js`，默认行为不变。`packages/reader/src/index.ts` 在打开 EPUB 时注入 Glossa matcher。
- `pdf.js` 在 `makePDF` 返回的 book 上挂 `pdf`（pdf.js 文档对象）与 `getPage(n)`（1 起），供宿主的 PDF 文本层搜索逐页取 `getTextContent()`。

## 升级 PDF 支持

1. 按目标提交所用的 PDF.js 版本更新 `@glossa/reader` 的 `pdfjs-dist` 锁定版本，主模块和 worker 一起升级。
2. 更新 `apps/desktop/public/pdfjs/` 下的 `cmaps/`、`standard_fonts/`、两份 CSS 和许可。源映射不随应用发布。
3. 重新套用上面的 `pdfjsBase` 本地修改，更新本文件版本号，并在桌面和 Android 验证可选中文字的 PDF、扫描件和翻页续读。

升级时整体替换本目录并更新本文件的提交号；业务差异放在 `packages/reader/`。
