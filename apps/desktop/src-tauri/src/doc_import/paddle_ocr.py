"""Bridge the PaddleOCR-VL document pipeline to Glossa's review blocks."""

import argparse
import json
import math
import os
from importlib.metadata import version
from pathlib import Path
from urllib.request import ProxyHandler, build_opener


LABELS = {
    "doc_title": "heading",
    "paragraph_title": "heading",
    "title": "heading",
    "abstract_title": "heading",
    "figure_title": "caption",
    "table_title": "caption",
    "chart_title": "caption",
    "vision_footnote": "caption",
    "image": "picture",
    "seal": "picture",
    "chart": "picture",
    "header_image": "picture",
    "footer_image": "picture",
    "table": "table",
    "formula": "formula",
    "display_formula": "formula",
    "inline_formula": "formula",
}
CROPS = {"picture", "table", "formula"}
MARGINAL_LABELS = {"header", "header_image", "footer", "footer_image", "number"}


def region(bbox, width, height):
    if not isinstance(bbox, (list, tuple)) or len(bbox) != 4:
        return None
    if not all(isinstance(value, (int, float)) and math.isfinite(value) for value in bbox):
        return None
    left, top, right, bottom = (
        min(1, max(0, value / scale))
        for value, scale in zip(bbox, (width, height, width, height))
    )
    return [left, top, right, bottom] if left < right and top < bottom else None


def page_blocks(page, number):
    width, height = page["width"], page["height"]
    if not all(
        isinstance(size, (int, float)) and math.isfinite(size) and size > 0
        for size in (width, height)
    ):
        raise ValueError(f"Invalid PaddleOCR-VL dimensions on page {number}")
    blocks = []
    for index, raw in enumerate(page["parsing_res_list"]):
        label = raw["block_label"]
        kind = LABELS.get(label, "paragraph")
        text = raw.get("block_content") or ""
        bounds = region(raw.get("block_bbox"), width, height)
        if (kind in CROPS and bounds is None) or (kind not in CROPS and not text.strip()):
            continue
        level = (1 if label in {"doc_title", "title"} else 2) if kind == "heading" else 0
        block = {
            "id": f"{number}:paddle:{index}",
            "kind": kind,
            "text": text.strip(),
            "level": level,
            "region": bounds,
        }
        if label in MARGINAL_LABELS:
            block["excluded"] = True
        blocks.append(block)
    return blocks


def select_pdf(path, output, first, last):
    from pypdfium2 import PdfDocument

    with PdfDocument(path) as document:
        total = len(document)
        if total == 0:
            raise ValueError("The PDF has no pages")
        if first is None and last is None:
            return path, 1, total
        if first is None or last is None or not 1 <= first <= last <= total:
            raise ValueError(f"The source page range must be within 1–{total}")
        if first == 1 and last == total:
            return path, first, last
        selection = output.with_name("selected-pages.pdf")
        with PdfDocument.new() as subset:
            subset.import_pages(document, pages=list(range(first - 1, last)))
            subset.save(selection)
        return selection, first, last


def service_options(args):
    if not args.backend:
        return {}
    base = f"http://127.0.0.1:{args.port}/v1"
    # Use an explicit loopback connection, independent of the system proxy.
    try:
        with build_opener(ProxyHandler({})).open(f"{base}/models", timeout=3):
            pass
    except OSError as exc:
        raise RuntimeError(f"Start the local {args.backend} service on port {args.port}") from exc
    return {
        "vl_rec_backend": args.backend,
        "vl_rec_server_url": base,
        "vl_rec_api_model_name": args.model,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--runtime-only", action="store_true")
    parser.add_argument("--check-models", action="store_true")
    parser.add_argument("--prepare", action="store_true")
    parser.add_argument("--input", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--first", type=int)
    parser.add_argument("--last", type=int)
    parser.add_argument("--backend", choices=("mlx-vlm-server", "vllm-server"))
    parser.add_argument("--port", type=int)
    parser.add_argument("--model")
    args = parser.parse_args()

    if version("paddleocr") != "3.8.0":
        raise RuntimeError("Glossa's OCR adapter requires PaddleOCR 3.8.0")
    version("paddlex")
    version("paddlepaddle")
    version("pypdfium2")
    options = {} if args.runtime_only else service_options(args)
    if args.check:
        return
    if args.check_models:
        cache = Path(os.environ.get("PADDLE_PDX_CACHE_HOME", Path.home() / ".paddlex"))
        models = cache / "official_models"
        if not (models / "PP-DocLayoutV4" / "inference.yml").is_file():
            raise RuntimeError("PP-DocLayoutV4 has not been downloaded")
        if not args.backend and not any(
            (folder / "inference.yml").is_file() or (folder / "config.json").is_file()
            for folder in models.glob("PaddleOCR-VL-1.8*")
        ):
            raise RuntimeError("PaddleOCR-VL 1.8 has not been downloaded")
        return
    from paddleocr import PaddleOCRVL

    pipeline = PaddleOCRVL(
        pipeline_version="v1.8",
        device="cpu",
        use_doc_orientation_classify=False,
        use_doc_unwarping=False,
        use_layout_deform=False,
        format_block_content=False,
        **options,
    )
    if args.prepare:
        return
    pdf, first, last = select_pdf(args.input, args.output, args.first, args.last)
    pages = {}
    for result in pipeline.predict_iter(str(pdf)):
        page = result.json["res"]
        index = page["page_index"]
        if not isinstance(index, int) or not 0 <= index <= last - first:
            raise ValueError(f"Invalid PaddleOCR-VL page index: {index}")
        number = first + index
        if number in pages:
            raise ValueError(f"Duplicate PaddleOCR-VL page: {number}")
        pages[number] = {"blocks": page_blocks(page, number)}
    with args.output.open("w", encoding="utf-8") as destination:
        json.dump(
            {"schema_name": "GlossaOcrPagesV1", "pages": pages},
            destination,
            ensure_ascii=False,
            allow_nan=False,
        )


if __name__ == "__main__":
    main()
