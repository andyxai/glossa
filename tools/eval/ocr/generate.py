#!/usr/bin/env python3
"""Generate synthetic OCR probes and hand-authored text/crop references."""

import argparse
import hashlib
import json
import random
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.pdfgen import canvas

WIDTH, HEIGHT = 1080, 1400
PDF_SIZE = (WIDTH / 2, HEIGHT / 2)
FONT_PATHS = (
    "/System/Library/Fonts/Hiragino Sans GB.ttc",
    "/System/Library/Fonts/PingFang.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
)
INK = "#252a2c"
MUTED = "#555e64"


def region(box):
    x0, y0, x1, y1 = box
    assert 0 <= x0 < x1 <= WIDTH and 0 <= y0 < y1 <= HEIGHT, box
    return [round(value / limit, 6) for value, limit in zip(box, (WIDTH, HEIGHT) * 2)]


class RasterPage:
    def __init__(self, font_path):
        self.image = Image.new("RGB", (WIDTH, HEIGHT), "#faf9f5")
        self.draw = ImageDraw.Draw(self.image)
        self.font_path = font_path
        self.fonts = {}
        self.blocks = []

    def font(self, size):
        if size not in self.fonts:
            self.fonts[size] = ImageFont.truetype(str(self.font_path), size)
        return self.fonts[size]

    def text(self, identifier, kind, x, y, lines, size=31, width=910, caption_of=None):
        step = size + 14
        font = self.font(size)
        boxes = []
        for index, line in enumerate(lines):
            xy = (x, y + step * index)
            bbox = self.draw.textbbox(xy, line, font=font, anchor="lt")
            assert bbox[2] - x <= width, (identifier, bbox, width)
            self.draw.text(
                xy,
                line,
                font=font,
                fill=MUTED if kind == "caption" else INK,
                anchor="lt",
            )
            boxes.append(bbox)
        block = {
            "id": identifier,
            "kind": kind,
            "text": "\n".join(lines),
            "box": region((x, y, max(b[2] for b in boxes), boxes[-1][3])),
        }
        if caption_of:
            block["captionOf"] = caption_of
        self.blocks.append(block)

    def figure(self, identifier, x, y, w, h):
        self.draw.rectangle(
            (x, y, x + w, y + h), fill="#f1f5f6", outline="#263947", width=4
        )
        left, right = x + 42, x + w - 35
        top, baseline = y + 25, y + h - 33
        self.draw.line(
            (left, top, left, baseline, right, baseline), fill="#354854", width=3
        )
        slot = (right - left) / 4
        for index, ratio in enumerate((0.43, 0.76, 0.61, 0.88)):
            start = round(left + slot * (index + 0.23))
            end = round(start + slot * 0.60)
            self.draw.rectangle(
                (start, baseline - (baseline - top) * ratio, end, baseline - 2),
                fill=("#1e6781", "#cf8c42", "#467865", "#36718a")[index],
            )
        self.blocks.append(
            {"id": identifier, "kind": "picture", "box": region((x, y, x + w, y + h))}
        )

    def table(self, identifier, x, y, rows, cell_width=132, cell_height=47):
        w, h = cell_width * len(rows[0]), cell_height * len(rows)
        for row_index, row in enumerate(rows):
            for col, value in enumerate(row):
                u, v = x + col * cell_width, y + row_index * cell_height
                self.draw.rectangle(
                    (u, v, u + cell_width, v + cell_height),
                    fill="#e8eef0" if row_index == 0 else "#ffffff",
                    outline="#344752",
                    width=2,
                )
                self.draw.text((u + 10, v + 11), value, font=self.font(21), fill=INK)
        self.blocks.append(
            {
                "id": identifier,
                "kind": "table",
                "cells": rows,
                "box": region((x, y, x + w, y + h)),
            }
        )

    def formula(self, identifier, x, y):
        self.draw.text((x, y + 17), "R =", fill=INK, font=self.font(36))
        self.draw.text((x + 97, y), "a + b", fill=INK, font=self.font(34))
        self.draw.line((x + 78, y + 47, x + 194, y + 47), fill=INK, width=3)
        self.draw.text((x + 125, y + 50), "2", fill=INK, font=self.font(34))
        self.blocks.append(
            {
                "id": identifier,
                "kind": "formula",
                "text": "R=(a+b)/2",
                "box": region((x, y, x + 195, y + 92)),
            }
        )


def phone_photo(page, path):
    shade = Image.new("L", page.image.size)
    for x in range(WIDTH):
        shade.paste(round(232 + 23 * x / WIDTH), (x, 0, x + 1, HEIGHT))
    image = ImageChops.multiply(page.image, shade.convert("RGB"))
    image.save(path, "JPEG", quality=84, subsampling=1)


def photocopy(page):
    size = (WIDTH * 52 // 100, HEIGHT * 52 // 100)
    raster = page.image.convert("L").resize(size, Image.Resampling.BILINEAR)
    raster = raster.filter(ImageFilter.GaussianBlur(0.6))
    values = random.Random(34).choices(range(232, 256), k=size[0] * size[1])
    return ImageChops.multiply(raster, Image.frombytes("L", size, bytes(values)))


def raster_pdf(path, image):
    pdf = canvas.Canvas(str(path), pagesize=PDF_SIZE, invariant=True)
    pdf.drawImage(ImageReader(image), 0, 0, width=PDF_SIZE[0], height=PDF_SIZE[1])
    pdf.save()


def native_text(pdf, identifier, kind, text, x, y, size, font="Helvetica"):
    pdf.setFont(font, size)
    pdf.drawString(x, PDF_SIZE[1] - y, text)
    width = stringWidth(text, font, size) * 2
    return {
        "id": identifier,
        "kind": kind,
        "text": text,
        "box": region((x * 2, (y - size) * 2, x * 2 + width, (y + size / 4) * 2)),
    }


def generate(output, font_path):
    output.mkdir(parents=True, exist_ok=True)
    cases = []

    def record(name, pages, variant):
        cases.append(
            {
                "input": name,
                "variant": variant,
                "pages": [{"blocks": page} for page in pages],
            }
        )

    en = RasterPage(font_path)
    en.text("heading", "heading", 80, 96, ["A field guide to river readings"], 49)
    en.text(
        "introduction",
        "paragraph",
        80,
        193,
        [
            "Read the marked scale from the shore.",
            "Take three readings before writing down a result.",
            "Keep the unit with every number in the notebook.",
        ],
    )
    en.figure("scale", 90, 399, 660, 320)
    en.text(
        "scale-caption",
        "caption",
        90,
        747,
        ["Figure 1. Four readings taken before noon."],
        26,
        caption_of="scale",
    )
    en.text(
        "conclusion",
        "paragraph",
        80,
        857,
        [
            "If one value is unusually high, repeat the reading.",
            "A single number cannot describe the whole river.",
        ],
    )
    phone_photo(en, output / "english-photo.jpg")
    record("english-photo.jpg", [en.blocks], "phone-like photo")

    zh = RasterPage(font_path)
    zh.text("heading", "heading", 80, 96, ["城市树木观察笔记"], 50)
    zh.text(
        "introduction",
        "paragraph",
        80,
        190,
        [
            "沿着街道记录树木的位置和树冠宽度。",
            "同一棵树需要连续观察三天，记录日期和天气。",
            "测量时保持相同视角，避免把影子算入树冠。",
        ],
    )
    zh.figure("canopy", 90, 388, 630, 298)
    zh.text(
        "canopy-caption",
        "caption",
        90,
        713,
        ["图一　四棵树在同一时间的观察记录。"],
        26,
        caption_of="canopy",
    )
    zh.text(
        "conclusion",
        "paragraph",
        80,
        825,
        [
            "下雨后叶片颜色会变深，这种变化需要单独标记。",
            "所有记录和照片都按当天的顺序整理。",
        ],
    )
    phone_photo(zh, output / "chinese-photo.jpg")
    record("chinese-photo.jpg", [zh.blocks], "phone-like photo")

    copy = RasterPage(font_path)
    copy.text("heading", "heading", 78, 99, ["水位记录和测量误差"], 42)
    copy.text(
        "rule",
        "paragraph",
        78,
        187,
        [
            "第一次测量后，等五分钟再读一次水位。",
            "如果两次差异超过两厘米，要重新检查刻度。",
            "Record every measurement before averaging.",
        ],
        29,
    )
    copy.table(
        "measurements",
        82,
        374,
        [["试次", "水位", "时间"], ["甲", "18 cm", "08:20"], ["乙", "19 cm", "08:25"]],
    )
    copy.text(
        "measurements-caption",
        "caption",
        82,
        546,
        ["表一　上午测量记录。"],
        26,
        caption_of="measurements",
    )
    copy.formula("mean", 83, 645)
    copy.text(
        "summary",
        "paragraph",
        78,
        788,
        [
            "最后计算两次有效测量的平均值。",
            "Check that the units agree before comparing results.",
        ],
        29,
    )
    raster_pdf(output / "photocopy.pdf", photocopy(copy))
    record("photocopy.pdf", [copy.blocks], "low-resolution photocopy")

    columns = RasterPage(font_path)
    columns.text("heading", "heading", 76, 99, ["Reading a coastal weather chart"], 48)
    columns.text(
        "left-start",
        "paragraph",
        76,
        224,
        [
            "Start with the wind direction.",
            "Check the scale at the bottom.",
            "Compare times in one zone.",
        ],
        27,
        440,
    )
    columns.figure("wind", 81, 377, 407, 254)
    columns.text(
        "wind-caption",
        "caption",
        81,
        646,
        ["Figure 1. Morning winds."],
        23,
        410,
        caption_of="wind",
    )
    columns.text(
        "left-end",
        "paragraph",
        76,
        744,
        [
            "Write the strongest value.",
            "Keep the original direction.",
        ],
        27,
        440,
    )
    columns.text(
        "right-start",
        "paragraph",
        569,
        224,
        [
            "Then record air pressure.",
            "A sharp drop may signal rain.",
            "Use new marks for new data.",
        ],
        27,
        440,
    )
    columns.table(
        "pressure",
        574,
        370,
        [["Hour", "Pressure"], ["08", "1007"], ["09", "1005"]],
        cell_width=168,
    )
    columns.text(
        "pressure-caption",
        "caption",
        574,
        535,
        ["Table 1. Hourly pressure."],
        23,
        410,
        caption_of="pressure",
    )
    columns.formula("rate", 574, 624)
    columns.text(
        "right-end",
        "paragraph",
        569,
        752,
        [
            "Compare the last two hours.",
            "Report the trend in words.",
        ],
        27,
        440,
    )
    raster_pdf(output / "two-column.pdf", columns.image)
    record("two-column.pdf", [columns.blocks], "rasterized two-column document")

    pdf = canvas.Canvas(
        str(output / "mixed-layer.pdf"), pagesize=PDF_SIZE, invariant=True
    )
    page_one = [
        native_text(
            pdf,
            "digital-heading",
            "heading",
            "Digital source page",
            40,
            80,
            27,
            "Helvetica-Bold",
        ),
        native_text(
            pdf,
            "digital-body",
            "paragraph",
            "Keep the original selectable text when it is available.",
            40,
            127,
            15,
        ),
    ]
    pdf.showPage()
    pdf.drawImage(ImageReader(zh.image), 0, 0, width=PDF_SIZE[0], height=PDF_SIZE[1])
    pdf.showPage()
    page_three = [
        native_text(
            pdf,
            "native-heading",
            "heading",
            "A page with two text sources",
            40,
            78,
            26,
            "Helvetica-Bold",
        ),
        native_text(
            pdf,
            "native-body",
            "paragraph",
            "This header is stored as searchable text.",
            40,
            124,
            15,
        ),
    ]
    patch = RasterPage(font_path)
    patch.text(
        "image-body",
        "paragraph",
        80,
        390,
        [
            "这一段只有图像，没有可选文字。",
            "扫描内容必须和原有文本按顺序合并。",
        ],
        34,
    )
    patch.figure("image-plot", 90, 538, 550, 286)
    patch.text(
        "image-plot-caption",
        "caption",
        90,
        846,
        ["图二　混合页面中的插图。"],
        26,
        caption_of="image-plot",
    )
    y0, y1 = 335, 945
    pdf.drawImage(
        ImageReader(patch.image.crop((0, y0, WIDTH, y1))),
        0,
        (HEIGHT - y1) / 2,
        width=WIDTH / 2,
        height=(y1 - y0) / 2,
    )
    pdf.save()
    record(
        "mixed-layer.pdf",
        [page_one, zh.blocks, page_three + patch.blocks],
        "text, raster and mixed pages",
    )

    truth = {
        "schema": 1,
        "coordinateSpace": "top-left fractions of the original page",
        "font": {
            "name": font_path.name,
            "sha256": hashlib.sha256(font_path.read_bytes()).hexdigest(),
        },
        "cases": cases,
    }
    (output / "reference.json").write_text(
        json.dumps(truth, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("output", type=Path)
    cli.add_argument(
        "--font",
        type=Path,
        help="Path to a font with Simplified Chinese and English glyphs.",
    )
    args = cli.parse_args()
    font_path = args.font or next(
        (Path(p) for p in FONT_PATHS if Path(p).is_file()), None
    )
    if not font_path:
        cli.error("provide --font with a Simplified Chinese font such as Noto Sans CJK")
    generate(args.output, font_path)
