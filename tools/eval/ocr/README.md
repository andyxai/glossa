# OCR、阅读顺序与裁图评测

这里的样本全部由代码生成。正文、段落顺序、标题标签、图表与公式的框、图注归属都直接写在生成器中。框使用原页左上角坐标，横纵分别归一化到 0–1。运行产物放在仓库忽略的 `runs/` 下。

| 样本 | 覆盖 |
|---|---|
| `english-photo.jpg`、`chinese-photo.jpg` | 中英文图片输入、图片与图注，带轻微照明差异和 JPEG 压缩 |
| `photocopy.pdf` | 降分辨率、模糊、灰度噪声下的中英正文、表格、表注和公式 |
| `two-column.pdf` | 两栏整页栅格；同一高度的正文、插图和表格验证读取顺序及裁切 |
| `mixed-layer.pdf` | 三页分别为可选文字、整页扫描，以及可选文字与扫描区域共存 |

这批样本用于尽早发现错序、漏页、重复文字和裁切边缘问题。照片样本模拟光照和压缩，实拍弯曲和透视、复杂出版物及较大文件需要后续验证。

## 复现

在仓库根目录运行。可把 `--font` 指向常用的简体中文字体。生成文件记录所用字体的 SHA-256。

```bash
eval_run="$PWD/runs/ocr/2026-12-04"
uv venv --python 3.12 "$eval_run/venv"
uv pip install --python "$eval_run/venv/bin/python" 'docling[rapidocr]==2.156.0' 'rapidocr==3.10.0' 'onnxruntime==1.32.0' 'pillow==13.0.0' 'reportlab==5.1.3' 'pypdf==7.2.0'
"$eval_run/venv/bin/python" tools/eval/ocr/generate.py "$eval_run/corpus"
export HF_HOME="$eval_run/hf"
export HF_HUB_DISABLE_TELEMETRY=1
"$eval_run/venv/bin/docling" --to json --ocr-engine rapidocr --ocr-lang ch --image-export-mode placeholder --output "$eval_run/warmup" "$eval_run/corpus/mixed-layer.pdf"
export HF_HUB_OFFLINE=1
export OMP_NUM_THREADS=4
"$eval_run/venv/bin/python" tools/eval/ocr/run.py rapidocr "$eval_run/corpus" "$eval_run/rapidocr"
"$eval_run/venv/bin/python" tools/eval/ocr/run.py docling-python "$eval_run/corpus" "$eval_run/docling-python"
"$eval_run/venv/bin/python" tools/eval/ocr/run.py docling-cli "$eval_run/corpus" "$eval_run/docling-cli" --docling "$eval_run/venv/bin/docling"
```

比较 Docling.rs 时使用官方 2.94.2 CLI 和该版本的版面、OCR、TableFormer 模型。可将模型放在可执行文件旁的 `.models/`。用 `--rust-ocr-mode default`、`layout_regions` 或 `pdf_aware_layout_regions` 选择对照模式。测试用 CLI 和模型的下载文件均通过发布页的 SHA-256。 [Docling 安装文档](https://docling-project.github.io/docling/getting_started/installation/) · [Docling.rs 2.94.2](https://github.com/docling-project/docling.rs/releases/tag/v2.94.2)

```bash
"$eval_run/venv/bin/python" tools/eval/ocr/run.py docling-rust "$eval_run/corpus" "$eval_run/docling-rust" --docling-rs /absolute/path/to/docling-rs --rust-ocr-mode layout_regions
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tools/eval/ocr
```

每个引擎保存原始识别结果、归一化坐标和 `outcome.json`。正文字符错误率按 Unicode NFKC 归一化后去空白计算。整页按输出顺序拼接，因此错序或把表格文字混进正文也会提高错误率。按区域分别匹配的错误率单独记录，以区分识别质量和阅读顺序。裁切报告同时记录参考区域覆盖率、裁入区域之外的面积、额外框、是否与邻近文字重叠及图注链接。公式框覆盖率阈值为 95%，以便找出边缘偏紧的框。

## 2026-12-04 基线

Apple 芯片 macOS 上的 5 份输入和 7 页全部处理完成。下表中插图、表格和公式的数据表示命中的参考区域数，公式另检查边缘覆盖。

| 本地配置 | 整页正文字符错误率 | 区域正文字符错误率 | 错序对 | 插图 | 表格 | 公式 | 图注挂接 |
|---|---:|---:|---:|---:|---:|---:|---:|
| RapidOCR 3.10.0 | 20.28% | 0.00% | 4 / 52 | 0 / 5 | 0 / 2 | 0 / 2 | 0 / 7 |
| Docling 2.156.0 + RapidOCR 3.10.0 | 0.36% | 0.36% | 0 / 52 | 5 / 5 | 2 / 2 | 2 / 2 | 6 / 7 |
| Docling.rs 2.94.2，默认 OCR 模式 | 11.74% | 1.51% | 2 / 52 | 5 / 5 | 2 / 2 | 2 / 2 | 6 / 7 |
| Docling.rs 2.94.2，`layout_regions` | 10.50% | 0.00% | 2 / 52 | 5 / 5 | 2 / 2 | 2 / 2 | 6 / 7 |

采用 **Docling 的本地 CLI，使用 RapidOCR 中文模型处理中英文**。这一配置在样本中保住了双栏正文顺序，也保留混合页的原文字层并补齐扫描文字。Docling.rs 的 `layout_regions` 模式也去掉了混合页的重复文字，双栏仍有两对错序。

所选配置的插图和表格都完整覆盖参考框，两个公式框分别覆盖 91.84% 和 88.16%。低清影印页还多出一个与表注重叠的图片框，表注文字虽被识别，模型未把它挂接到表格。后续预览保留原页，允许裁切框留边、移动和删框，并能按需要调整图文顺序。输出用用户确认后的原页坐标裁切，可共享给 EPUB 与 Markdown。

模型已缓存时，禁止联网取模型后实跑 CLI，5 份输入均成功，指标与同配置的 Python API 一致。每份以单独 CLI 进程处理约 8.1–8.9 秒，含进程启动。版面和 TableFormer 模型缓存本机约 510 MiB，另外需要 Python 与转换依赖。测试记录中的 Heron 权重修订为 `8f39ad3c0b4c58e9c2d2c84a38465abf757272d8`，TableFormer 权重修订为 `fc0f2d45e2218ea24bce5045f58a389aed16dc23`。

## 桌面验收

复用同一目录下生成的 5 份样本和模型缓存。从仓库根执行以下命令。原生测试用独立书库导入照片和 PDF，再把版面 JSON 与源页 PDF 交给桌面 UI 工装。浏览器完成校对并生成确认后的原页裁图，原生保存器打包两种格式。第二次浏览器运行重新打开实际生成的 EPUB。使用新的运行目录可重复验收，原生保存沿用产品的同名保护。

```bash
export GLOSSA_OCR_DESKTOP_RUN="$eval_run"
export PATH="$eval_run/venv/bin:$PATH"
node scripts/tauri-profile.mjs desktop test --lib prepare_desktop_ocr_corpus -- --ignored
python3 tools/e2e/build-site.py
node tools/e2e/checks/run.mjs --scenario-module=tools/eval/ocr/desktop.mjs \
  --out="$eval_run/desktop-review"
node scripts/tauri-profile.mjs desktop test --lib export_reviewed_desktop_ocr_corpus -- --ignored
node tools/e2e/checks/run.mjs --scenario-module=tools/eval/ocr/desktop.mjs \
  --only=ocr-desktop-epub-reader --out="$eval_run/desktop-reader"
```

产物保存在 `desktop-exports/`，原页校对和重开截图分别保存在 `desktop-review/` 和 `desktop-reader/`。2026-12-04 在 Apple 芯片 macOS 上完成原生 OCR 与导出，使用 Chrome 验证桌面界面。低清样本的重叠框已排除，表注已挂回表格。桌面预览中的两个公式框补边后均完整覆盖标注区域。迁移后的 5 份 Markdown 均可访问附件，两种格式中的 9 张 JPEG 内容一致。双栏、低清和混合页的验收仍以本页的合成样本为限。

macOS 调试应用已构建。测试窗口的辅助功能接口超时，系统文件对话框尚未单独签收。原生写入文件和桌面界面所选路径均有以上分段验收覆盖。
