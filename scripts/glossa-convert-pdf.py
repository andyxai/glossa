"""Count and crop source PDF pages for the headless Glossa converter."""

import base64
import io
import json
import sys
from contextlib import closing

from pypdfium2 import PdfDocument


def crop_jpeg(document, number, region):
    left, top, right, bottom = region
    if not (1 <= number <= len(document) and 0 <= left < right <= 1 and 0 <= top < bottom <= 1):
        raise ValueError(f"Invalid crop on page {number}")
    with closing(document[number - 1]) as page:
        width, height = page.get_size()
        scale = min(4, 1800 / max((right - left) * width, (bottom - top) * height))
        margins = (left * width, (1 - bottom) * height, (1 - right) * width, top * height)
        with closing(page.render(scale=scale, crop=margins)) as bitmap:
            image = bitmap.to_pil().convert("RGB")
            output = io.BytesIO()
            image.save(output, format="JPEG", quality=86)
    return base64.b64encode(output.getvalue()).decode("ascii")


def main():
    task, path = sys.argv[1:]
    with closing(PdfDocument(path)) as document:
        if task == "count":
            result = len(document)
        elif task == "crops":
            result = [crop_jpeg(document, number, region) for number, region in json.load(sys.stdin)]
        else:
            raise ValueError(f"Unknown task: {task}")
    json.dump(result, sys.stdout)


if __name__ == "__main__":
    main()
