import base64
import io
import json
import os
import zipfile
import zlib

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")
os.makedirs(OUT, exist_ok=True)

CH1_PARAS = [
    "夜晚的风穿过窗棂，月光落在旧书页上，像是给文字镀了一层薄银。",
    "她合上书，听见远处钟声，月光在墙面上缓缓移动。",
    "第一段用于验证标注：这句话里的月光应该可以被选中并划线。",
    "有人相信，月光能把人的记忆照得更清楚。",
    "他在页边写下批注，月光恰好照亮了那行字。",
    "翻过一页，月光依旧，故事却已经换了地方。",
    "小镇的屋顶覆着薄霜，月光让瓦片看起来像鱼鳞。",
    "她想起童年的夏夜，月光下有人讲故事。",
    "风停了，月光像水一样漫过门槛。",
    "他把书签夹在这一页，月光停在书脊上。",
    "远处的山只剩轮廓，月光替它描了边。",
    "这一章的最后一句仍然写着月光，然后文字安静下来。",
]

CH2_PARAS = [
    "第二天清晨，海面像一块未打磨的镜子。",
    "渔夫收起网，数着今天的收成，海鸥在桅杆旁盘旋。",
    "她说，潮汐有它自己的钟表，从不迟到。",
    "午后云层压低，远处的岛屿被雾吞没。",
    "傍晚时分，灯塔第一次亮起，光柱扫过海面。",
]

CH3_PARAS = [
    "最后一章回到书桌前，台灯代替了月光。",
    "他把一路的见闻写进笔记，字迹有些潦草。",
    "笔记的最后一页只有一句话：阅读是缓慢的抵达。",
    "窗外又起风了，书页轻轻翻动。",
]

P1 = "".join(f"<p>{p}</p>" for p in CH1_PARAS)
P2 = "".join(f"<p>{p}</p>" for p in CH2_PARAS)
P3 = "".join(f"<p>{p}</p>" for p in CH3_PARAS)

CH4_BODY = (
    "<p>这一页用于验证脚注与插图。阅读是缓慢的抵达"
    '<a epub:type="noteref" href="#fn1" id="ref1">[1]</a>。</p>'
    '<p><img src="pic.png" alt="示意图"/></p>'
    '<aside epub:type="footnote" id="fn1"><p>脚注：抵达不是终点，而是下一次出发。</p></aside>'
)

# 1x1 红色 PNG，用于插图查看器回归
PNG_BYTES = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)
EPUB_CONTAINER = """<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>"""



def chapter(title, body):
    return f"""<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="zh-CN">
<head><meta charset="utf-8"/><title>{title}</title></head>
<body><h1>{title}</h1>{body}</body>
</html>"""


def build_epub(path):
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        z.writestr("META-INF/container.xml", EPUB_CONTAINER)
        z.writestr(
            "OEBPS/content.opf",
            """<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:glossa-e2e-0001</dc:identifier>
    <dc:title>测试之书</dc:title>
    <dc:language>zh-CN</dc:language>
    <dc:creator>测试作者</dc:creator>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch3" href="ch3.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch4" href="ch4.xhtml" media-type="application/xhtml+xml"/>
    <item id="pic" href="pic.png" media-type="image/png"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/><itemref idref="ch2"/><itemref idref="ch3"/><itemref idref="ch4"/>
  </spine>
</package>""",
        )
        z.writestr(
            "OEBPS/nav.xhtml",
            """<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="zh-CN">
<head><title>目录</title></head>
<body><nav epub:type="toc" id="toc"><h1>目录</h1><ol>
<li><a href="ch1.xhtml">第一章 夜读</a></li>
<li><a href="ch2.xhtml">第二章 海边</a></li>
<li><a href="ch3.xhtml">第三章 归途</a></li>
<li><a href="ch4.xhtml">第四章 抵达</a></li>
</ol></nav></body></html>""",
        )
        z.writestr("OEBPS/ch1.xhtml", chapter("第一章 夜读", P1))
        z.writestr("OEBPS/ch2.xhtml", chapter("第二章 海边", P2))
        z.writestr("OEBPS/ch3.xhtml", chapter("第三章 归途", P3))
        z.writestr("OEBPS/ch4.xhtml", chapter("第四章 抵达", CH4_BODY))
        z.writestr("OEBPS/pic.png", PNG_BYTES)


def build_long_toc_epub(path):
    numbers = range(1, 49)
    manifest = "".join(
        f'<item id="ch{n}" href="ch{n}.xhtml" media-type="application/xhtml+xml"/>'
        for n in numbers
    )
    spine = "".join(f'<itemref idref="ch{n}"/>' for n in numbers)
    groups = []
    for start in (1, 17, 33):
        entries = "".join(
            f'<li><a href="ch{n}.xhtml">Entry {n:02d}</a></li>' for n in range(start, start + 16)
        )
        groups.append(f'<li><a href="ch{start}.xhtml">Part {len(groups) + 1}</a><ol>{entries}</ol></li>')
    nav = '<nav epub:type="toc"><ol>' + "".join(groups) + "</ol></nav>"
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        z.writestr("META-INF/container.xml", EPUB_CONTAINER)
        z.writestr("OEBPS/content.opf", f"""<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:glossa:qa:long-toc</dc:identifier>
    <dc:title>Glossa Long Contents QA</dc:title>
    <dc:language>en</dc:language>
  </metadata>
  <manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>{manifest}</manifest>
  <spine>{spine}</spine>
</package>""")
        z.writestr("OEBPS/nav.xhtml", chapter("Contents", nav))
        for n in numbers:
            z.writestr(f"OEBPS/ch{n}.xhtml", chapter(f"QA Chapter {n:02d}", P1))


def build_txt(path, encoding="utf-8"):
    parts = []
    for n, title, paras in (
        (1, "第一章 星图", ["星河在屏幕上缓慢旋转，他把坐标抄进本子。", "观测站的夜里很安静，只有设备的风扇声。", "星河这个词在本章出现了几次，用来测试搜索结果。"] * 3),
        (2, "第二章 潮汐", ["潮汐表贴在墙上，每一行都有精确的时刻。", "她用手指沿着曲线走，像在读一首很长的诗。", "星河这个词在第二章再次出现。"] * 3),
        (3, "第三章 归途", ["回程的车上，他合上笔记本。", "窗外的星河被城市灯光冲淡。", "故事到这里结束。"] * 2),
    ):
        parts.append(title)
        parts.append("")
        parts.extend(paras)
        parts.append("")
    with open(path, "w", encoding=encoding) as f:
        f.write("\n".join(parts))


def simple_pdf(pages, raster=None):
    """Each page contains text or the optional scan raster."""
    objects = []
    font_obj = 3
    # 1 catalog, 2 pages tree, 3 font
    page_obj_ids = []
    content_obj_ids = []
    next_id = 4
    for _ in pages:
        page_obj_ids.append(next_id)
        next_id += 1
        content_obj_ids.append(next_id)
        next_id += 1

    objects.append((1, "<< /Type /Catalog /Pages 2 0 R >>"))
    kids = " ".join(f"{pid} 0 R" for pid in page_obj_ids)
    objects.append((2, f"<< /Type /Pages /Kids [{kids}] /Count {len(pages)} >>"))
    objects.append((3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"))
    resources = f"/Font << /F1 {font_obj} 0 R >>"
    if raster:
        scan_width, scan_height, scan_rgb = raster
        compressed = zlib.compress(scan_rgb)
        objects.append((next_id, (
            f"<< /Type /XObject /Subtype /Image /Width {scan_width} /Height {scan_height} "
            f"/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length {len(compressed)} >>\nstream\n"
        ), compressed))
        resources += f" /XObject << /Scan {next_id} 0 R >>"

    for i, (pid, cid) in enumerate(zip(page_obj_ids, content_obj_ids)):
        text = pages[i]
        if text is None:
            stream = b"q 612 0 0 792 0 0 cm /Scan Do Q\n" if raster else b""
        else:
            escaped = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
            stream = (
                f"BT /F1 24 Tf 72 700 Td ({escaped}) Tj ET\n"
                f"BT /F1 12 Tf 72 660 Td (Glossa PDF fixture page {i + 1}) Tj ET\n"
            ).encode("utf-8")
        objects.append(
            (
                pid,
                f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
                f"/Resources << {resources} >> /Contents {cid} 0 R >>",
            )
        )
        objects.append((cid, f"<< /Length {len(stream)} >>\nstream\n", stream))

    # serialize with correct xref offsets
    out = io.BytesIO()
    out.write(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = {0: 0}
    for obj in objects:
        oid = obj[0]
        offsets[oid] = out.tell()
        if len(obj) == 2:
            out.write(f"{oid} 0 obj\n{obj[1]}\nendobj\n".encode("utf-8"))
        else:
            head, stream = obj[1], obj[2]
            out.write(f"{oid} 0 obj\n{head}".encode("utf-8"))
            out.write(stream)
            out.write(b"\nendstream\nendobj\n")
    xref = out.tell()
    size = max(offsets) + 1
    out.write(f"xref\n0 {size}\n".encode("utf-8"))
    out.write(b"0000000000 65535 f \n")
    for i in range(1, size):
        out.write(f"{offsets[i]:010d} 00000 n \n".encode("utf-8"))
    out.write(f"trailer\n<< /Size {size} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode("utf-8"))
    return out.getvalue()


def sample_scan():
    width, height = 306, 396
    rgb = bytearray(b"\xff" * (width * height * 3))

    def rectangle(left, top, right, bottom, color):
        row = bytes(color) * (right - left)
        for y in range(top, bottom):
            start = (y * width + left) * 3
            rgb[start:start + len(row)] = row

    rectangle(25, 51, 125, 57, (37, 45, 54))
    rectangle(25, 62, 96, 65, (82, 95, 104))
    rectangle(25, 86, 87, 211, (36, 152, 77))
    rectangle(87, 86, 195, 211, (28, 89, 175))
    rectangle(25, 222, 100, 226, (82, 95, 104))
    return width, height, bytes(rgb)


epub_path = os.path.join(OUT, "test.epub")
long_toc_path = os.path.join(OUT, "long-toc.epub")
txt_path = os.path.join(OUT, "test.txt")
gbk_path = os.path.join(OUT, "test-gbk.txt")
pdf_path = os.path.join(OUT, "text.pdf")
scan_path = os.path.join(OUT, "scan.pdf")
cover_path = os.path.join(OUT, "cover.png")
build_epub(epub_path)
build_long_toc_epub(long_toc_path)
build_txt(txt_path)
build_txt(gbk_path, encoding="gbk")
with open(pdf_path, "wb") as f:
    f.write(simple_pdf([f"Glossa page {i + 1}" for i in range(6)]))
with open(scan_path, "wb") as f:
    f.write(simple_pdf([None, None, None, None], raster=sample_scan()))
with open(cover_path, "wb") as f:
    f.write(PNG_BYTES)


def b64(path):
    with open(path, "rb") as f:
        return base64.b64encode(f.read()).decode("ascii")


fixtures = {
    "epub": b64(epub_path),
    "longToc": b64(long_toc_path),
    "txt": b64(txt_path),
    "gbk": b64(gbk_path),
    "pdf": b64(pdf_path),
    "scan": b64(scan_path),
    "cover": b64(cover_path),
}
with open(os.path.join(OUT, "fixtures.js"), "w", encoding="utf-8") as f:
    f.write("window.__GLOSSA_FIXTURES__ = ")
    json.dump(fixtures, f)
    f.write(";\n")
print("epub", os.path.getsize(epub_path), "txt", os.path.getsize(txt_path), "pdf", os.path.getsize(pdf_path), "scan", os.path.getsize(scan_path))
