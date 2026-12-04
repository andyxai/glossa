# 一期与二期验收 fixture

`generate.py` 以 Python 标准库生成 10 类书籍与 1 张封面，产物写到 `out/`（已忽略，不入库）。扫描 PDF 在装有 Pillow 时渲染可读的整页图像，未安装时回退为占位图。文本与插图均为自建合成内容，不含受版权保护的整书。

```bash
python3 tools/fixtures/generate.py             # 全部，约 57MB
python3 tools/fixtures/generate.py --skip-large  # 跳过 50MB 与百万字样本
```

## 与验收项的对应

| # | 文件 | 覆盖点 | 对应验收 |
|---|---|---|---|
| 1 | `zh-novel.epub` | 中文分章、长段落、脚注、插图、内嵌封面 | 出口 1、3、8 |
| 2 | `en-novel.epub` | 英文整词、大小写、连字符、内嵌封面 | 出口 1、8 |
| 3 | `rtl.epub` | 希伯来/阿拉伯 RTL、`page-progression-direction`、目录 | 出口 1 |
| 4 | `academic-text.pdf` | 文字层、目录书签、选区与区域标注 | 出口 1、3 |
| 5 | `scanned.pdf` | 无文字层、四页可读整页图像、缩放与无选区提示 | 出口 1、8 |
| 6 | `gbk.txt` | GBK 识别、分章、手动换编码 | 出口 1 |
| 7 | `footnotes-dense.epub` | 12 条密集脚注、弹注、回跳 | 出口 1、8 |
| 8 | `huge-50mb.epub` | 50MB+ 打开性能、索引后台化 | 出口 4 |
| 9 | `million-chars.epub` | 100 万字搜索性能与内存 | 出口 4、5 |
| 10 | `phase2-compile.epub` | 9 章正文 + 附录 + 脚注，约 3.6 千字，每章带唯一要点句与检索锚点句，编译成本低 | 二期出口 1、3、4、5、6 |
| — | `cover.png` | 封面导入/替换 | 出口 3 |

## 复核方式

```bash
cd tools/fixtures/out
unzip -tqq zh-novel.epub && echo ok
unzip -tqq phase2-compile.epub && echo ok
unzip -l phase2-compile.epub | grep -c 'OEBPS/.*xhtml'   # 应含 9 章 + 附录 + 目录
file academic-text.pdf scanned.pdf huge-50mb.epub million-chars.epub
grep -c Tj academic-text.pdf   # 文字层操作符，应 > 0
grep -c Tj scanned.pdf         # 扫描件，应为 0
```

`huge-50mb.epub` 以 4 个存储态二进制资源把压缩后的文件体积推到 50MB 以上；`million-chars.epub` 的正文字符数约 100 万（按 XHTML 去标签统计约 1,001,142）。

## 边界

- 生成器不负责启动应用；导入、阅读、性能计时需在桌面构建上人工执行。
- 这些 fixture 不进入 `tools/e2e` 的浏览器 mock；mock 用的小样书由 `tools/e2e/prepare.py` 单独生成。
