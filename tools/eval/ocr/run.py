#!/usr/bin/env python3
"""Compare local OCR and layout engines against the same source images and PDFs."""

import argparse
import json
import shutil
import subprocess
import tempfile
import time
import unicodedata
from collections import Counter
from contextlib import closing
from itertools import combinations
from pathlib import Path

TEXT = {"heading", "paragraph", "caption"}
REGIONS = {"picture", "table", "formula"}
LABELS = {
    "title": "heading",
    "section_header": "heading",
    "text": "paragraph",
    "paragraph": "paragraph",
    "list_item": "paragraph",
    "caption": "caption",
    "picture": "picture",
    "table": "table",
    "formula": "formula",
}


def clock():
    return time.perf_counter()


def save_json(path, data):
    path.write_text(
        json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


def load_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def docling_pages(doc):
    pages = {int(number): [] for number in doc["pages"]}
    nodes = {
        node["self_ref"]: node
        for category in (
            "texts",
            "pictures",
            "tables",
            "groups",
            "form_items",
            "key_value_items",
        )
        for node in doc.get(category, [])
    }
    caption_parents = {
        caption["$ref"]: node["self_ref"]
        for node in nodes.values()
        for caption in node.get("captions", [])
    }
    seen = set()

    def visit(node):
        reference = node.get("self_ref")
        if reference in seen:
            return
        seen.add(reference)
        kind = LABELS.get(node.get("label"))
        if kind:
            for source in node.get("prov", []):
                number = source["page_no"]
                size = doc["pages"][str(number)]["size"]
                box = source["bbox"]
                x0, x1 = sorted((box["l"] / size["width"], box["r"] / size["width"]))
                y0, y1 = sorted((box["t"] / size["height"], box["b"] / size["height"]))
                if box.get("coord_origin") == "BOTTOMLEFT":
                    y0, y1 = 1 - y1, 1 - y0
                text = node.get("text", "")
                if len(node.get("prov", [])) > 1 and "charspan" in source:
                    start, end = source["charspan"]
                    text = text[start:end]
                block = {
                    "id": reference,
                    "kind": kind,
                    "box": [x0, y0, x1, y1],
                    "text": text,
                }
                if reference in caption_parents:
                    block["captionOf"] = caption_parents[reference]
                pages[number].append(block)
        for ref in node.get("children", []):
            child = nodes.get(ref["$ref"])
            if child is not None:
                visit(child)

    visit(doc["body"])
    return [pages.get(i, []) for i in range(1, max(pages, default=0) + 1)]


def python_docling():
    from docling.datamodel.base_models import InputFormat
    from docling.datamodel.pipeline_options import PdfPipelineOptions, RapidOcrOptions
    from docling.document_converter import (
        DocumentConverter,
        ImageFormatOption,
        PdfFormatOption,
    )

    options = PdfPipelineOptions(
        ocr_options=RapidOcrOptions(lang=["ch"]), do_ocr=True, do_table_structure=True
    )
    converter = DocumentConverter(
        format_options={
            InputFormat.PDF: PdfFormatOption(pipeline_options=options),
            InputFormat.IMAGE: ImageFormatOption(pipeline_options=options),
        }
    )

    def convert(path, log_dir):
        result = converter.convert(path, raises_on_error=True)
        data = result.document.export_to_dict()
        if not data.get("pages"):
            raise RuntimeError(f"Docling returned {result.status} with no pages")
        save_json(log_dir / "docling.json", data)
        return docling_pages(data)

    return convert


def rust_docling(executable, ocr_mode):
    def convert(path, log_dir):
        with (
            (log_dir / "docling.json").open("wb") as stdout,
            (log_dir / "stderr.txt").open("wb") as stderr,
        ):
            process = subprocess.run(
                [
                    str(executable),
                    "--to",
                    "json",
                    "--no-url-fetch",
                    "--no-progress",
                    "--ocr-lang",
                    "ch",
                    "--ocr-mode",
                    ocr_mode,
                    str(path),
                ],
                cwd=executable.parent,
                stdout=stdout,
                stderr=stderr,
                check=False,
                timeout=240,
            )
        if process.returncode:
            raise RuntimeError(
                (log_dir / "stderr.txt").read_text(encoding="utf-8").strip()
            )
        return docling_pages(load_json(log_dir / "docling.json"))

    return convert


def cli_docling(executable):
    def convert(path, log_dir):
        with (log_dir / "cli.log").open("wb") as log:
            process = subprocess.run(
                [
                    str(executable),
                    "--to",
                    "json",
                    "--ocr-engine",
                    "rapidocr",
                    "--ocr-lang",
                    "ch",
                    "--image-export-mode",
                    "placeholder",
                    "--output",
                    str(log_dir),
                    str(path),
                ],
                stdout=log,
                stderr=subprocess.STDOUT,
                check=False,
                timeout=240,
            )
        if process.returncode:
            raise RuntimeError(
                (log_dir / "cli.log").read_text(encoding="utf-8").strip()
            )
        return docling_pages(load_json(log_dir / (path.stem + ".json")))

    return convert


def glossa_paddle(executable):
    from pypdfium2 import PdfDocument

    def request(payload):
        result = subprocess.run(
            [str(executable)],
            input=json.dumps(payload),
            capture_output=True,
            encoding="utf-8",
            timeout=900,
        )
        if result.returncode:
            raise RuntimeError(result.stderr.strip())
        return json.loads(result.stdout)

    def recognize(path, count, log_dir):
        pages = []
        for first in range(1, count + 1, 12):
            last = min(first + 11, count)
            result = request(dict(
                task="recognize", engine="paddleocr-vl", source=str(path), first=first, last=last
            ))
            save_json(log_dir / f"paddle-{first}-{last}.json", result)
            for number in range(first, last + 1):
                blocks = result["pages"][str(number)]["blocks"]
                pages.append([
                    {**block, "box": block["region"]}
                    for block in blocks
                    if block["region"] and not block.get("excluded")
                ])
        return pages

    def convert(path, log_dir):
        if path.suffix.lower() == ".pdf":
            with PdfDocument(path) as pdf:
                count = len(pdf)
            return recognize(path, count, log_dir)

        with tempfile.TemporaryDirectory(dir=log_dir) as temporary:
            photos = Path(temporary) / "photos"
            photos.mkdir()
            shutil.copyfile(path, photos / path.name)
            source = Path(temporary) / "source.pdf"
            request(dict(task="photos", source=str(photos), destination=str(source), title=path.stem))
            return recognize(source, 1, log_dir)

    return convert


def rapid_ocr():
    from PIL import Image
    from pypdfium2 import PdfDocument
    from rapidocr import RapidOCR

    engine = RapidOCR(params={"EngineConfig.onnxruntime.intra_op_num_threads": 4})

    def recognize(im):
        width, height = im.size
        result = engine(im)
        if result.boxes is None:
            return []
        blocks = []
        for index, (box, line, score) in enumerate(
            zip(result.boxes, result.txts, result.scores)
        ):
            x0, y0 = box.min(axis=0)
            x1, y1 = box.max(axis=0)
            blocks.append(
                {
                    "id": str(index),
                    "kind": "paragraph",
                    "box": [
                        float(x0 / width),
                        float(y0 / height),
                        float(x1 / width),
                        float(y1 / height),
                    ],
                    "text": line,
                    "confidence": float(score),
                }
            )
        return blocks

    def convert(path, _log_dir):
        if path.suffix.lower() != ".pdf":
            with Image.open(path) as picture:
                return [recognize(picture.convert("RGB"))]
        with PdfDocument(path) as pdf:
            pages = []
            for number in range(len(pdf)):
                with (
                    closing(pdf.get_page(number)) as page,
                    closing(page.render(scale=2)) as bitmap,
                ):
                    pages.append(recognize(bitmap.to_pil().convert("RGB")))
            return pages

    return convert


def area(box):
    x0, y0, x1, y1 = box
    return max(0, x1 - x0) * max(0, y1 - y0)


def intersection(a, b):
    return area((max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])))


def fraction(part, whole):
    return part / whole if whole else 0


def clean(text):
    return "".join(
        char for char in unicodedata.normalize("NFKC", text) if not char.isspace()
    )


def edits(a, b):
    row = list(range(len(b) + 1))
    for index, left in enumerate(a, start=1):
        next_row = [index]
        for column, right in enumerate(b, start=1):
            next_row.append(
                min(
                    row[column] + 1, next_row[-1] + 1, row[column - 1] + (left != right)
                )
            )
        row = next_row
    return row[-1]


def score_page(expected, predicted):
    expected_text = [block for block in expected if block["kind"] in TEXT]
    predicted_text = [block for block in predicted if block["kind"] in TEXT]
    reference = clean("".join(block["text"] for block in expected_text))
    actual = clean("".join(block["text"] for block in predicted_text))

    # Match OCR line(s) back to reference paragraphs on the original page. This
    # keeps transcription errors separate from changes to paragraph order.
    matches = {block["id"]: [] for block in expected_text}
    for index, block in enumerate(predicted_text):
        if not expected_text or not clean(block["text"]):
            continue
        nearest = max(
            expected_text, key=lambda test: intersection(test["box"], block["box"])
        )
        overlap = intersection(nearest["box"], block["box"])
        if fraction(overlap, min(area(nearest["box"]), area(block["box"]))) >= 0.45:
            matches[nearest["id"]].append((index, block))

    rank = [
        matches[block["id"]][0][0] for block in expected_text if matches[block["id"]]
    ]
    headings = [block for block in expected_text if block["kind"] == "heading"]
    block_edits = sum(
        edits(
            clean(block["text"]),
            clean("".join(hit["text"] for _, hit in matches[block["id"]])),
        )
        for block in expected_text
    )
    order_pairs = list(combinations(rank, 2))

    # Same-kind boxes are paired once. Missing and mistyped objects remain misses
    # so a whole raster page classified as a figure cannot score as an intact crop.
    crops = []
    possible = [block for block in predicted if block["kind"] in REGIONS]
    for truth in [block for block in expected if block["kind"] in REGIONS]:
        actual_box = max(
            [block for block in possible if block["kind"] == truth["kind"]],
            key=lambda block: intersection(block["box"], truth["box"]),
            default=None,
        )
        shared = intersection(truth["box"], actual_box["box"]) if actual_box else 0
        truth_area = area(truth["box"])
        predicted_area = area(actual_box["box"]) if actual_box else 0
        captions = [
            block for block in expected_text if block.get("captionOf") == truth["id"]
        ]
        associated = (
            sum(
                any(
                    hit.get("captionOf") == actual_box["id"]
                    for _, hit in matches[caption["id"]]
                )
                for caption in captions
            )
            if shared
            else 0
        )
        if shared:
            possible.remove(actual_box)
        crops.append(
            {
                "id": truth["id"],
                "kind": truth["kind"],
                "detected": bool(shared),
                "iou": round(fraction(shared, truth_area + predicted_area - shared), 4),
                "coverage": round(fraction(shared, truth_area), 4),
                "spill": round(fraction(predicted_area - shared, predicted_area), 4),
                "overlapsOtherText": bool(shared)
                and any(
                    fraction(
                        intersection(block["box"], actual_box["box"]),
                        area(block["box"]),
                    )
                    > 0.05
                    for block in expected_text
                ),
                "captions": len(captions),
                "attachedCaptions": associated,
                "box": actual_box["box"] if shared else None,
            }
        )
    return {
        "chars": len(reference),
        "orderedEdits": edits(reference, actual),
        "blockEdits": block_edits,
        "textBlocks": len(expected_text),
        "matchedTextBlocks": len(rank),
        "headings": len(headings),
        "matchedHeadings": sum(
            any(hit["kind"] == "heading" for _, hit in matches[block["id"]])
            for block in headings
        ),
        "orderPairs": len(order_pairs),
        "inversions": sum(left > right for left, right in order_pairs),
        "crops": crops,
        "unmatchedCrops": Counter(block["kind"] for block in possible),
        "labels": Counter(block["kind"] for block in predicted),
    }


def summarize(cases):
    pages = [page for case in cases for page in case.get("pages", [])]
    crops = [crop for page in pages for crop in page["crops"]]

    def total(key):
        return sum(page[key] for page in pages)

    return {
        "casesPassed": sum("error" not in case for case in cases),
        "cases": len(cases),
        "orderedCER": round(fraction(total("orderedEdits"), total("chars")), 4),
        "blockCER": round(fraction(total("blockEdits"), total("chars")), 4),
        "textBlockCoverage": round(
            fraction(total("matchedTextBlocks"), total("textBlocks")), 4
        ),
        "matchedHeadings": total("matchedHeadings"),
        "headings": total("headings"),
        "inversions": total("inversions"),
        "orderPairs": total("orderPairs"),
        "crops": {
            kind: {
                "found": sum(
                    crop["detected"] for crop in crops if crop["kind"] == kind
                ),
                "total": sum(crop["kind"] == kind for crop in crops),
                "withFullEdges": sum(
                    crop["kind"] == kind and crop["coverage"] >= 0.95 for crop in crops
                ),
                "extra": sum(page["unmatchedCrops"][kind] for page in pages),
            }
            for kind in sorted(REGIONS)
        },
        "meanCropIoU": round(
            fraction(sum(crop["iou"] for crop in crops), len(crops)), 4
        ),
        "cropsOverlappingText": sum(crop["overlapsOtherText"] for crop in crops),
        "attachedCaptions": sum(crop["attachedCaptions"] for crop in crops),
        "captions": sum(crop["captions"] for crop in crops),
    }


def evaluate(convert, corpus, output):
    results = []
    for case in load_json(corpus / "reference.json")["cases"]:
        started = clock()
        path = corpus / case["input"]
        evidence = output / path.stem
        evidence.mkdir(parents=True, exist_ok=True)
        try:
            predicted = convert(path, evidence)
            if len(predicted) != len(case["pages"]):
                raise RuntimeError(
                    f"expected {len(case['pages'])} pages; got {len(predicted)}"
                )
            elapsed = round(clock() - started, 2)
            save_json(evidence / "prediction.json", predicted)
            cases = [
                score_page(actual["blocks"], found)
                for actual, found in zip(case["pages"], predicted)
            ]
            results.append({"input": path.name, "seconds": elapsed, "pages": cases})
            print(f"{path.name}: {elapsed:.2f}s", flush=True)
        except (RuntimeError, ValueError, OSError, subprocess.SubprocessError) as error:
            missing = [score_page(page["blocks"], []) for page in case["pages"]]
            results.append({"input": path.name, "error": str(error), "pages": missing})
            print(f"{path.name}: {error}", flush=True)
    outcome = {"summary": summarize(results), "cases": results}
    save_json(output / "outcome.json", outcome)
    print(json.dumps(outcome["summary"], ensure_ascii=False), flush=True)
    return outcome["summary"]["casesPassed"] == len(results)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument(
        "engine",
        choices=["docling-cli", "docling-python", "docling-rust", "paddleocr-vl", "rapidocr"],
    )
    cli.add_argument("corpus", type=Path)
    cli.add_argument("output", type=Path)
    cli.add_argument(
        "--docling-rs", type=Path, help="Path to the local Docling.rs CLI binary."
    )
    cli.add_argument("--docling", type=Path, help="Path to the installed Docling CLI.")
    cli.add_argument("--core", type=Path, help="Path to the Glossa conversion binary.")
    cli.add_argument(
        "--rust-ocr-mode",
        choices=["default", "layout_regions", "pdf_aware_layout_regions", "full_page"],
        default="default",
    )
    args = cli.parse_args()
    if args.engine == "docling-rust":
        if not args.docling_rs:
            cli.error("--docling-rs must point to the local executable")
        engine = rust_docling(args.docling_rs.resolve(), args.rust_ocr_mode)
    elif args.engine == "docling-cli":
        if not args.docling:
            cli.error("--docling must point to the installed executable")
        engine = cli_docling(args.docling.resolve())
    elif args.engine == "paddleocr-vl":
        if not args.core:
            cli.error("--core must point to the glossa-convert-core executable")
        engine = glossa_paddle(args.core.resolve())
    else:
        engine = python_docling() if args.engine == "docling-python" else rapid_ocr()
    raise SystemExit(
        0 if evaluate(engine, args.corpus.resolve(), args.output.resolve()) else 1
    )
