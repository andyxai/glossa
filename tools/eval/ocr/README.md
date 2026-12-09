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

## PaddleOCR-VL-1.8 跨平台运行与验证

PaddleOCR-VL 是桌面内置的 `document.ocr` 插件，可在功能目录启停。对照片书或扫描 PDF 选择「转换并另存 → 识别图文并校对 → PaddleOCR-VL 1.8」。初次使用可在对话框下载模型并准备运行库。PP-DocLayoutV4 检测版面和阅读顺序，PaddleOCR-VL-1.8 识别区块。页码和坐标用于原页校对与裁图，随后可另存 EPUB、重排 PDF 或 Markdown。 [PaddleOCR 完整流程](https://www.paddleocr.ai/main/en/version3.x/pipeline_usage/PaddleOCR-VL.html)

| 平台 | CPU 验证环境 | 加速候选 |
|---|---|---|
| macOS Apple Silicon | 原生 ARM64 | MLX-VLM 加速识别阶段，优先比较约 1.09 GB 的 8 位权重和约 0.70 GB 的 4 位权重。 [Apple Silicon 指南](https://www.paddleocr.ai/main/en/version3.x/pipeline_usage/PaddleOCR-VL-Apple-Silicon.html) · [魔搭 8 位](https://modelscope.cn/models/mlx-community/PaddleOCR-VL-1.8-8bit) · [魔搭 4 位](https://modelscope.cn/models/mlx-community/PaddleOCR-VL-1.8-4bit) |
| Windows x64 | 原生 x64 | NVIDIA 走 WSL2 后端的 Docker Desktop，运行官方 Linux CUDA 镜像。 [Docker Desktop GPU 指南](https://docs.docker.com/desktop/features/gpu/) |
| Linux x64 | 原生 x64 | NVIDIA 使用官方 3.8 Docker 镜像及配套 vLLM 镜像。 [1.8 部署指南](https://www.paddleocr.ai/main/en/version3.x/algorithm/PaddleOCR-VL/PaddleOCR-VL-1.8.html) |

默认 CPU 环境使用 Python 3.12、PaddlePaddle 3.2.1 和 PaddleOCR 3.8.0，装在用户目录的 `.glossa/paddleocr-vl/venv`。首批平台与 Linux ARM64 的二进制依赖均可解算，完整文档推理按下述样本验收。也可将 `GLOSSA_PADDLEOCR_PYTHON` 指向已有虚拟环境的 Python 绝对路径。中国大陆系统地区优先魔搭社区，其他地区优先 Hugging Face。桌面准备模型时可手动切换，CLI 可用 `PADDLE_PDX_MODEL_SOURCE` 覆盖。 [PaddlePaddle 二进制包](https://pypi.org/project/paddlepaddle/3.2.1/#files)

在仓库根目录运行以下命令。将 `sample.pdf` 换成本地扫描 PDF 或照片目录。选择 `pdf` 输出时需安装 Calibre。

```text
cargo build --manifest-path apps/desktop/src-tauri/Cargo.toml --features conversion-cli --bin glossa-convert-core
node scripts/glossa-convert.mjs --setup-paddleocr
node scripts/glossa-convert.mjs --ocr-engine paddleocr-vl --doctor --formats epub,md
node scripts/glossa-convert.mjs sample.pdf --ocr-engine paddleocr-vl --pages 1 --formats epub,md --output runs/ocr/paddle-vl-1.8
```

使用加速服务时，在用户目录的 `.glossa/paddleocr-vl/backend.json` 写入配置并启动对应服务。Glossa 通过 `127.0.0.1` 连接识别服务，版面分析继续由宿主的 PaddlePaddle 在本机 CPU 上执行。

| 配置 | 运行方式 |
|---|---|
| `{"backend":"mlx","port":8111}` | Apple Silicon 上启动 MLX-VLM 的 OpenAI 兼容服务。默认模型是 `mlx-community/PaddleOCR-VL-1.8-8bit`，可用 `model` 指定 4 位模型名或服务可访问的本地权重路径。 |
| `{"backend":"vllm","port":8118}` | 在 Linux NVIDIA 或 Windows WSL2/Docker 上启动官方 vLLM 镜像，将服务端口映射到宿主回环地址。默认服务模型名为 `PaddleOCR-VL-1.8-0.9B`。 |
| `{"backend":"cpu"}` 或省略配置文件 | 原生 CPU 完整推理。 |

在生成语料的 Python 环境运行 `python tools/eval/ocr/run.py paddleocr-vl runs/ocr/2026-12-04/corpus runs/ocr/paddle-eval --core apps/desktop/src-tauri/target/debug/glossa-convert-core`，Windows 将可执行文件名加上 `.exe`。评测复用实际转换后端，保存每批识别 JSON，并对照照片、影印 PDF、双栏和混合文字层样本的字符错误率、阅读顺序和裁切坐标。MLX 还应单独抽查公式、罕见字和竖排原页。

## EPUB 插图矢量化

照片书与扫描 PDF 进入 OCR 校对后，选择 EPUB 即可看到「将 EPUB 插图转为矢量图」。默认未勾选。Glossa 检查本地运行库、权重或推理服务，并显示机器的统一内存或 NVIDIA 显存。有可用运行环境时，Apple Silicon 的建议档位是至少 24 GiB 统一内存，NVIDIA 的建议档位是至少 16 GiB 显存。配置低于建议档位时仍可选择尝试。

Glossa 将插图裁切交给本地 Unlimited-SVG 做低温度重绘。表格和公式沿用原页裁切，失败或无法安全嵌入的 SVG 会用原图导出。保存后会报告矢量图和保留原图的数量。 [Unlimited-SVG 官方推理](https://github.com/baidu/Unlimited-SVG#inference)

Apple Silicon 可在用户目录的 `.glossa/unlimited-svg/backend.json` 配置 `python` 和 `weights` 两个绝对路径，分别指向安装了社区 `unlimited_svg_mlx` 的虚拟环境和 MLX 权重目录。缺省使用该目录下的 `venv/bin/python` 和 `weights`。Linux 或 Windows 的 WSL2 可以运行官方 vLLM 服务，默认使用本机 `127.0.0.1:10000` 和模型名 `Unlimited-SVG`，可在同一配置文件覆盖 `port` 和 `model`。Glossa 的识别图片只发往本机服务。 [社区 MLX 运行库](https://github.com/hanxiao/unlimited-svg-mlx) · [MLX 8 位权重](https://huggingface.co/Xylolabs/Unlimited-SVG-MLX-8bit)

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

## 公开扫描件复测

2026-12-04 另取三个公开馆藏的 11 页。PDF 仅抽取指定页并保留原文字层和扫描图像。《芥子园画传》使用馆藏 JPEG 直接导入图片书。下载原件和本地导出放在 `runs/ocr/2026-12-04-public/`。

| 样本 | 输入页 | 原页核对发现 |
|---|---|---|
| [NASA《阿波罗 11 号初步科学报告》](https://ntrs.nasa.gov/citations/19700000726) | PDF 第 27–31 页，印刷页 19–23 | 双栏抽检页先读完整左栏再读右栏，5 页共生成 9 张原页裁图。横转图版的一条侧排图注出现乱码，部分照片内的标记也被重复识别为正文。 |
| [联合国 1972 年人类环境会议报告中文影印](https://digitallibrary.un.org/record/523249/files/A_?ln=es) | PDF 第 11–13 页，印刷页 3–5 | 默认 PDF 后端无法解析这 3 页。改用 PDFium 后能打开，旧文字层含大量乱码。检测到这类破损文字后自动重跑整页 OCR，可恢复可读正文。个别错字及主标题落到页尾的顺序问题仍需校对。 |
| [《芥子园画传》馆藏页图](https://www.loc.gov/item/2021666444/) | 馆藏第 4–6 张，取 50% 分辨率 JPEG | 三张能按页序导入，能识别出竖排繁体字。默认栏序从左到右，与原书从右到左的顺序相反。第一页还把「序」重复判成图片。 |

三个样本均由原生保存器生成 EPUB 和 Markdown。三个 EPUB 在桌面浏览器工装中重新打开并命中抽检关键词。Markdown 连同附件迁移后，12 个 JPEG 附件均可读，文件内容与 EPUB 内的 JPEG 一致。对中文影印件，抽检的 3 页里无效控制字符和替换字符的合计由 56 降为 0。合成混合文字层样本仍通过保留原有文字与补识别扫描区的回归。

复测其他馆藏时，在运行目录增加 `desktop-samples.json`，用 `name` 指定产物文件名，用 `files` 列出 `corpus/` 下的相对路径。单个 PDF 直接导入，多张 JPEG 按 `files` 的顺序导入图片书。复用上节的原生和浏览器验收命令，首次输出沿用默认校对状态，便于对照原页定位错误。检测出的页眉和页脚默认排除，校对时可恢复。中文影印样本首页原先仅有页码的 EPUB 章节因此消失。

```json
[
  { "name": "apollo-11-photo-report", "files": ["apollo-11-photo-report.pdf"] },
  { "name": "stockholm-1972-zh", "files": ["stockholm-1972-zh.pdf"] },
  { "name": "mustard-seed-garden", "files": ["loc-004.jpg", "loc-005.jpg", "loc-006.jpg"] }
]
```
