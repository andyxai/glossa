#!/usr/bin/env python3
"""生成一期验收用的 9 类 fixture，只用标准库；扫描 PDF 有 Pillow 时渲染可读整页，否则回退占位图。

产物写到 tools/fixtures/out/，不入库。所有文本为自建合成内容，
不引入受版权保护的整书。
"""

import argparse
import hashlib
import io
import os
import random
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_OUT = os.path.join(HERE, "out")

def make_png(width, height, base=(40, 80, 160)):
    """标准库生成渐变 PNG；1x1 占位图无法人工核对封面替换与插图显示。"""
    import struct
    import zlib

    raw = bytearray()
    span_x = max(1, width - 1)
    span_y = max(1, height - 1)
    for y in range(height):
        raw.append(0)
        for x in range(width):
            raw.extend((
                (base[0] + x * 120 // span_x) % 256,
                (base[1] + y * 100 // span_y) % 256,
                (base[2] + (x + y) * 60 // max(1, width + height - 2)) % 256,
            ))

    def chunk(kind, data):
        return (
            struct.pack(">I", len(data))
            + kind
            + data
            + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
        )

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(bytes(raw), 9))
        + chunk(b"IEND", b"")
    )


# EPUB 插图与封面；尺寸足以肉眼核对
PNG_BYTES = make_png(480, 320)
COVER_BYTES = make_png(600, 900, base=(90, 50, 40))


def chapter_xhtml(title, body, lang="zh-CN", rtl=False):
    direction = ' dir="rtl"' if rtl else ""
    return f"""<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="{lang}"{direction}>
<head><meta charset="utf-8"/><title>{title}</title></head>
<body{direction}><h1>{title}</h1>{body}</body>
</html>"""


def write_epub(path, *, title, lang, chapters, nav_items, rtl=False,
               extra_manifest=(), extra_files=(), stored_files=(), cover=None):
    """chapters/nav_items/extra_manifest 为 (id, href, title/body) 形式。"""
    manifest = [
        '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'
    ]
    cover_meta = ""
    if cover is not None:
        manifest.append(
            '<item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/>'
        )
        extra_files = tuple(extra_files) + (("cover.png", cover),)
        cover_meta = '\n    <meta name="cover" content="cover"/>'
    spine = []
    for item_id, href, _ in chapters:
        manifest.append(f'<item id="{item_id}" href="{href}" media-type="application/xhtml+xml"/>')
        spine.append(f'<itemref idref="{item_id}"/>')
    for item_id, href, media_type in extra_manifest:
        manifest.append(f'<item id="{item_id}" href="{href}" media-type="{media_type}"/>')

    nav_lis = "".join(f'<li><a href="{href}">{nav_title}</a></li>' for href, nav_title in nav_items)
    direction = ' page-progression-direction="rtl"' if rtl else ""
    book_id = "urn:uuid:" + hashlib.sha1(title.encode("utf-8")).hexdigest()

    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        zf.writestr(
            "META-INF/container.xml",
            """<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>""",
        )
        zf.writestr(
            "OEBPS/content.opf",
            f"""<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">{book_id}</dc:identifier>
    <dc:title>{title}</dc:title>
    <dc:language>{lang}</dc:language>
    <dc:creator>Glossa 验收夹具</dc:creator>{cover_meta}
  </metadata>
  <manifest>
    {"".join(manifest)}
  </manifest>
  <spine{direction}>
    {"".join(spine)}
  </spine>
</package>""",
        )
        nav_direction = ' dir="rtl"' if rtl else ""
        zf.writestr(
            "OEBPS/nav.xhtml",
            f"""<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="{lang}"{nav_direction}>
<head><title>目录</title></head>
<body{nav_direction}><nav epub:type="toc" id="toc"><h1>目录</h1><ol>{nav_lis}</ol></nav></body>
</html>""",
        )
        for _, href, body in chapters:
            zf.writestr(f"OEBPS/{href}", body)
        for name, data in extra_files:
            zf.writestr(f"OEBPS/{name}", data)
        for name, data in stored_files:
            zf.writestr(f"OEBPS/{name}", data, compress_type=zipfile.ZIP_STORED)


def build_zh_novel(path):
    long_para = (
        "小镇的钟楼在黄昏敲了七下，声音越过屋脊，落在河面上，又被风送回岸边。"
        "她沿着石阶往下走，手里那本旧书的边角已经磨白，书页间夹着一片干枯的叶子。"
        "每一次翻页，叶子都会轻轻响一下，像是有人在很远的地方提醒她，故事还没有结束。"
    ) * 4
    body1 = (
        f"<p>{long_para}</p>"
        "<p>第一章用来验证分章、长段落与基础选区；这句话里的月光可以被选中。</p>"
        '<p>他合上书，听见远处钟声<a epub:type="noteref" href="#n1" id="r1">[1]</a>。</p>'
        '<aside epub:type="footnote" id="n1"><p>脚注：钟声来自河对岸的旧教堂。</p></aside>'
        '<p><img src="pic.png" alt="示意图"/></p>'
    )
    body2 = "".join(
        f"<p>第二章第 {i} 段：潮汐有它自己的钟表，渔夫按着它的刻度收网。</p>" for i in range(1, 13)
    )
    body3 = "".join(
        f"<p>第三章第 {i} 段：归途很长，书页很轻，月光替山脊描了边。</p>" for i in range(1, 9)
    )
    chapters = [
        ("ch1", "ch1.xhtml", chapter_xhtml("第一章 夜读", body1)),
        ("ch2", "ch2.xhtml", chapter_xhtml("第二章 海边", body2)),
        ("ch3", "ch3.xhtml", chapter_xhtml("第三章 归途", body3)),
    ]
    nav = [("ch1.xhtml", "第一章 夜读"), ("ch2.xhtml", "第二章 海边"), ("ch3.xhtml", "第三章 归途")]
    write_epub(
        path,
        title="月光下的旧书",
        lang="zh-CN",
        chapters=chapters,
        nav_items=nav,
        extra_manifest=[("pic", "pic.png", "image/png")],
        extra_files=[("pic.png", PNG_BYTES)],
        cover=COVER_BYTES,
    )


def build_en_novel(path):
    body1 = (
        "<p>The lighthouse keeper counted the ships at dusk, one by one, until the horizon "
        "had swallowed the last of them. Well-known routes were marked in pencil, and a "
        "long-forgotten chart hung above the desk.</p>"
        "<p>Hyphenated words such as state-of-the-art and self-evident are here to exercise "
        "whole-word search, casing, and line breaking. The word lighthouse appears again.</p>"
    )
    body2 = (
        "<p>At dawn the sea was a sheet of unpolished glass. Gulls circled the mast, and the "
        "keeper wrote: <em>Lighthouse. Lighthouse. Lighthouse.</em></p>"
        "<p>Search should treat Lighthouse, lighthouse, and LIGHTHOUSE as the same word when "
        "case folding is enabled.</p>"
    )
    chapters = [
        ("ch1", "ch1.xhtml", chapter_xhtml("Chapter One: The Keeper", body1, lang="en")),
        ("ch2", "ch2.xhtml", chapter_xhtml("Chapter Two: The Glass Sea", body2, lang="en")),
    ]
    nav = [("ch1.xhtml", "Chapter One: The Keeper"), ("ch2.xhtml", "Chapter Two: The Glass Sea")]
    write_epub(path, title="The Lighthouse Keeper", lang="en", chapters=chapters, nav_items=nav,
               cover=COVER_BYTES)


def build_rtl_epub(path):
    body1 = (
        "<p>הַשֶּׁמֶשׁ שָׁקְעָה מֵאֲחוֹרֵי הָהָר, וְהָרוּחַ נָשְׁבָה בַּחַלּוֹן.</p>"
        "<p>הוּא פָּתַח אֶת הַסֵּפֶר וְקָרָא בְּשֶׁקֶט, עַד שֶׁהָאוֹר נִגְמַר.</p>"
        "<p>دخل الكاتب الغرفة بهدوء ووضع الكتاب على الطاولة.</p>"
    )
    body2 = (
        "<p>בַּבֹּקֶר הָיָה הַיָּם שָׁקֵט כְּמַרְאָה, וְהַסְּפִינוֹת חָזְרוּ אֶל הַנָּמֵל.</p>"
        "<p>הִיא כָּתְבָה בַּמַּחְבֶּרֶת: הַקְּרִיאָה הִיא הַגָּעָה אִטִּית.</p>"
    )
    chapters = [
        ("ch1", "ch1.xhtml", chapter_xhtml("פרק ראשון", body1, lang="he", rtl=True)),
        ("ch2", "ch2.xhtml", chapter_xhtml("פרק שני", body2, lang="he", rtl=True)),
    ]
    nav = [("ch1.xhtml", "פרק ראשון"), ("ch2.xhtml", "פרק שני")]
    write_epub(path, title="ספר לבדיקת כיוון", lang="he", chapters=chapters,
               nav_items=nav, rtl=True)


def build_footnotes_epub(path):
    paragraphs = []
    notes = []
    for i in range(1, 13):
        paragraphs.append(
            f'<p>第 {i} 段正文，用来验证脚注弹注与回跳。'
            f'<a epub:type="noteref" href="#fn{i}" id="ref{i}">[{i}]</a>'
            "阅读是缓慢的抵达，而注释让抵达有了坐标。</p>"
        )
        notes.append(
            f'<aside epub:type="footnote" id="fn{i}"><p>脚注 {i}：这是一条密集脚注，'
            f'用于验证弹注定位与回跳箭头。<a href="#ref{i}">↩</a></p></aside>'
        )
    body = "".join(paragraphs + notes)
    chapters = [
        ("ch1", "ch1.xhtml", chapter_xhtml("第一章 密集脚注", body)),
        ("ch2", "ch2.xhtml", chapter_xhtml("第二章 对照组", "<p>本章没有脚注，用于对照。</p>")),
    ]
    nav = [("ch1.xhtml", "第一章 密集脚注"), ("ch2.xhtml", "第二章 对照组")]
    write_epub(path, title="脚注密集之书", lang="zh-CN", chapters=chapters, nav_items=nav)


PHASE2_CHAPTERS = [
    (
        "刻意练习",
        "本章要点：刻意练习需要明确目标、即时反馈，并持续在能力边缘工作。",
        "检索锚点：刻意练习把大目标拆成可重复评估的小动作。",
        [
            "练习不是时间的堆积，而是对具体弱点的反复修正。先确定一个可以观察的目标，再把动作拆到足够小，使每次尝试都能得到对错判断。",
            "目标越模糊，练习越容易退化成重复。把「学得更好」改写成「今天能独立复述这一节的三个论点」，练习才有可检验的落点。",
            "反馈最好来自结果本身，而不是旁人的鼓励。做完一道题立刻核对答案，比一周后看总评更容易发现偏差出现在哪一步。",
            "停留在已经熟练的部分会带来舒适感，却几乎不产生进步。把难度调到略高于当前水平，错误率保持在可以承受的范围，学习才会持续发生。",
            "分解子技能是常见做法：先把整体流程拆成动作，再分别训练，最后重新组合。拆得太细会失去上下文，拆得太粗又无法定位问题，需要反复调整。",
            "记录每次练习的失败点，比记录练习时长更有价值。失败点稳定出现的位置，往往就是下一步应该投入时间的地方。",
            "这一术语常被追溯到埃里克森的研究<a epub:type=\"noteref\" href=\"#n1\" id=\"r1\">[1]</a>，本段只作验收样例。",
            "<aside epub:type=\"footnote\" id=\"n1\"><p>脚注：此处为样书脚注，用于验证弹注与回跳，不构成学术引用。</p></aside>",
        ],
    ),
    (
        "间隔重复",
        "本章要点：间隔重复利用遗忘曲线，把复习安排在即将忘记之前。",
        "检索锚点：间隔重复的关键变量是间隔长度而不是复习总次数。",
        [
            "记忆在初次学习后迅速衰减，随后趋于平缓。把复习放在遗忘曲线的陡降段，用较小的成本换回较大的保持率。",
            "连续重复十次同一内容，效果通常不如分散在十天里各复习一次。分散带来的是每次复习都需要重新提取，而提取本身会强化记忆。",
            "间隔不是越长越好。间隔过长会让内容彻底遗忘，复习退化成重新学习；间隔过短则几乎没有提取难度。",
            "可以按掌握程度设置不同间隔：刚学会的内容间隔短，稳定掌握的内容间隔长，答错的内容回到更短的间隔重新排队。",
            "间隔重复与主动回忆经常一起使用。只看答案的复习会高估掌握程度，先合上书回忆再核对，才能暴露真实缺口。",
            "复习内容需要打散。把同一主题的题目集中在一起，会让人误以为已经熟练，因为解题策略被上下文直接提示了。",
        ],
    ),
    (
        "检索练习",
        "本章要点：检索练习要求在没有提示的情况下主动提取，而不是重复阅读。",
        "检索锚点：检索练习的效果来自提取过程，而不是重复接触材料。",
        [
            "重读会带来熟悉感，熟悉感又容易被误认为掌握。合上书复述、默写或自问自答，才能检验信息是否真的可取用。",
            "提取越费力，强化效果通常越明显，前提是最终能够答对。完全答不出时应及时回到材料，而不是长时间空想。",
            "自测题应从不同角度覆盖同一知识点。只记住一种提问方式，换一个问法就可能失效。",
            "检索练习可以很轻量：读完一节写三句话的摘要，或者用一句话回答「这一节解决了什么问题」。",
            "把检索结果写下来，便于之后对比。第一次答错的地方，第二次仍答错，说明需要换一种学习方式而不是简单重复。",
            "检索练习与间隔重复结合，构成大多数高效学习方案的骨架。两者的共同点是主动，区别在于关注提取还是关注时间安排。",
        ],
    ),
    (
        "交错练习",
        "本章要点：交错练习把不同题型混在一起，训练辨别该用哪种方法。",
        "检索锚点：交错练习训练的是判断用哪种方法，而不仅是把方法用对。",
        [
            "集中练习同一类题目，会让人在不知不觉中获得上下文提示。题目一混排，选择方法的压力就回来了，而这正是真实场景的要求。",
            "交错会让当下的正确率下降，却常常提升长期表现。短期指标变差不等于学习无效，需要看延迟后的测验结果。",
            "交错不是随意打乱。先分别学会每种方法，再进入混合练习，否则会在还不具备工具时被选择问题卡住。",
            "混合练习应包含容易混淆的题型。越是看起来相似、实际解法不同的题目，越值得放在一起对比。",
            "每次交错练习后做一次归因：错在方法选择，还是错在计算与表达。两类错误需要不同的补救方式。",
            "交错练习的成本较高，适合安排在精力较好的时段。疲劳状态下混排题目，容易把选择失误误判为知识缺口。",
        ],
    ),
    (
        "费曼技巧",
        "本章要点：用自己的话讲清楚，是发现理解缺口最快的方式。",
        "检索锚点：讲不清楚的地方，就是需要回到原文的地方。",
        [
            "选择一个概念，假设要讲给完全不了解的人听。不能使用原文的措辞，也不能跳过推导，只保留必要的术语。",
            "讲解过程中卡住、含糊或只能重复原文，说明理解还停留在表面。把这些位置记下来，回到材料重新阅读。",
            "重新阅读后再次讲解，直到可以用日常语言说明概念是什么、为什么成立、在什么条件下不成立。",
            "举一个反例往往比再举一个正例更能检验理解。能说清楚概念不适用于哪些情况，才算真正掌握边界。",
            "讲解对象可以是自己。写一段解释并放置一天，第二天再读，别扭的句子通常对应没想清楚的部分。",
            "费曼技巧不替代练习。它负责暴露缺口，填补缺口仍需要针对性的练习与反馈。",
        ],
    ),
    (
        "组块化",
        "本章要点：组块化把零散信息压缩成有意义的整体，降低工作记忆负担。",
        "检索锚点：组块化依赖模式识别，而不是单纯增加记忆容量。",
        [
            "工作记忆一次能处理的信息有限。把多个元素组织成一个有名字、有结构的整体，可以显著降低同时需要记住的元素数量。",
            "组块来自反复接触后的模式识别。新手看到的是一个个孤立步骤，熟练者看到的是可以整体调用的结构。",
            "组块不是背诵缩写。只有理解了元素之间的关系，组块才能在需要时被正确展开。",
            "从下往上构建组块：先熟悉基本元素，再把它们组合成小结构，最后把小结构组合成更大的结构。",
            "从上往下使用组块：先看整体框架，再回到细节，避免在局部徘徊太久而失去方向。",
            "组块需要练习才能稳定。把同一结构应用到不同材料上，组块才会从特定情境中脱离出来。",
        ],
    ),
    (
        "元认知",
        "本章要点：元认知是对自己知道什么、不知道什么的持续判断。",
        "检索锚点：元认知偏差通常表现为高估掌握程度。",
        [
            "学习前先估计难度与所需时间，学习后对比实际结果。反复校准之后，计划才会越来越接近真实。",
            "熟悉感是最常见的错觉。看过一遍材料并不等于能在需要时提取，判断掌握程度应以提取结果为准。",
            "错题归因要区分三类：知识缺口、方法选择错误、执行失误。归因不同，补救方式完全不同。",
            "监控自己的注意力状态。连续学习后的疲劳会带来虚假的熟练感，此时更适合整理笔记而不是攻难题。",
            "把学习目标写成可观察的行为，例如「能在一页纸内解释清楚」。可观察的目标更容易被检验。",
            "定期回顾学习记录，找出反复出现的失误模式。元认知的价值在于调整策略，而不是增加自责。",
        ],
    ),
    (
        "反馈回路",
        "本章要点：有效反馈指向具体行为，并给出下一步可以尝试的动作。",
        "检索锚点：反馈回路需要缩短从行动到结果的距离。",
        [
            "结果反馈告诉我们对不对，过程反馈告诉我们为什么。只有结果反馈时，学习者容易靠试错，成本高且不稳定。",
            "反馈越及时，越容易与具体动作对应。隔了很久才收到的评价，往往只能判断好坏，无法定位原因。",
            "反馈应指向可以改变的行为，而不是对人的评价。「这一步跳过了验证」比「不够细心」更有用。",
            "过度频繁的反馈会打断练习节奏，让学习者依赖外部提示。可以在练习中段减少提示，在结束后集中复盘。",
            "反馈需要被使用。记录反馈、制定调整方案、在下一次练习中验证，回路才算闭合。",
            "自我反馈可以通过对照标准实现。先明确合格的标准，再逐项检查自己的输出，减少对他人的依赖。",
        ],
    ),
    (
        "迁移学习",
        "本章要点：迁移学习把在一个情境中学到的方法用到另一个情境。",
        "检索锚点：迁移依赖对原理的抽象，而不是对表面特征的记忆。",
        [
            "只在一种情境中练习，学到的可能是情境本身。换材料、换问法、换场景后仍能使用，才说明方法被真正掌握。",
            "迁移需要抽象。把具体例子中的共同结构提取出来，形成可以带走的规则，再回到新情境中检验。",
            "变式练习有助于迁移。同一原理用不同表面特征呈现，学习者才会被迫关注结构而不是细节。",
            "近迁移发生在相似情境之间，远迁移跨越领域。远迁移更困难，需要更明确的原理讲解与更多对照案例。",
            "迁移失败时先检查前提条件。原情境中的隐含假设在新情境中可能不成立，照搬方法会得到错误结论。",
            "把方法连同适用条件一起记录。知道什么时候不该用，和知道怎么用同样重要。",
        ],
    ),
]

PHASE2_APPENDIX = [
    "本附录列出样书中反复出现的术语，用于验证编译产物中的概念页与出处链接。",
    "刻意练习：围绕明确目标与即时反馈，在能力边缘进行的针对性练习。",
    "间隔重复：把复习分散到多个时间点，利用遗忘规律提高长期保持率。",
    "检索练习：在不依赖材料的情况下主动提取信息，以检验并强化记忆。",
    "交错练习：把不同题型混合安排，训练方法选择与辨别能力。",
    "费曼技巧：用日常语言向他人解释概念，以暴露理解缺口。",
    "组块化：把零散元素组织成有结构的整体，降低工作记忆负担。",
    "元认知：对自己认知过程的监控与调节，包括对掌握程度的判断。",
    "反馈回路：从行动到结果再到调整的闭环，强调反馈的具体与及时。",
    "迁移学习：把已掌握的方法或原理应用到新的情境中。",
    "隐藏流：仅用于排版、不参与正文统计的内容，不计入稳定页码。",
]


def build_phase2_epub(path):
    chapters = []
    nav = []
    for idx, (title, key, anchor, paragraphs) in enumerate(PHASE2_CHAPTERS, start=1):
        parts = [f"<p>{key}</p>"]
        for paragraph in paragraphs:
            parts.append(paragraph if paragraph.startswith("<aside") else f"<p>{paragraph}</p>")
        parts.append(f"<p>{anchor}</p>")
        chapters.append((f"ch{idx}", f"ch{idx}.xhtml",
                         chapter_xhtml(f"第{idx}章 {title}", "".join(parts))))
        nav.append((f"ch{idx}.xhtml", f"第{idx}章 {title}"))
    appendix_body = "".join(f"<p>{line}</p>" for line in PHASE2_APPENDIX)
    chapters.append(("appendix", "appendix.xhtml", chapter_xhtml("附录 术语表", appendix_body)))
    nav.append(("appendix.xhtml", "附录 术语表"))
    write_epub(path, title="二期验收样书", lang="zh-CN", chapters=chapters, nav_items=nav,
               cover=COVER_BYTES)


# ---------------------------------------------------------------- PDF


class PdfBuilder:
    def __init__(self):
        self.objects = {}
        self._next = 1

    def reserve(self):
        oid = self._next
        self._next += 1
        return oid

    def set(self, oid, body):
        assert isinstance(body, bytes)
        self.objects[oid] = body

    def add(self, body):
        oid = self.reserve()
        self.set(oid, body)
        return oid

    def add_stream(self, extra_dict, data):
        oid = self.reserve()
        head = b"<< " + extra_dict + b" /Length " + str(len(data)).encode("ascii") + b" >>\nstream\n"
        self.set(oid, head + data + b"\nendstream")
        return oid

    def write(self, path):
        out = io.BytesIO()
        out.write(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
        offsets = {}
        for oid in sorted(self.objects):
            offsets[oid] = out.tell()
            out.write(f"{oid} 0 obj\n".encode("ascii"))
            out.write(self.objects[oid])
            out.write(b"\nendobj\n")
        xref = out.tell()
        out.write(f"xref\n0 {self._next}\n".encode("ascii"))
        out.write(b"0000000000 65535 f \n")
        for oid in range(1, self._next):
            out.write(f"{offsets[oid]:010d} 00000 n \n".encode("ascii"))
        out.write(
            f"trailer\n<< /Size {self._next} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode("ascii")
        )
        with open(path, "wb") as f:
            f.write(out.getvalue())


def pdf_text_stream(lines, font="F1"):
    parts = []
    y = 720
    for line, size in lines:
        escaped = line.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
        parts.append(f"BT /{font} {size} Tf 72 {y} Td ({escaped}) Tj ET")
        y -= size + 14
    return ("\n".join(parts) + "\n").encode("latin-1")


def build_academic_pdf(path):
    pdf = PdfBuilder()
    catalog = pdf.reserve()
    pages = pdf.reserve()
    font = pdf.add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")

    page_ids = []
    for i in range(8):
        lines = [
            ("A Synthetic Paper on Local-First Reading", 20),
            (f"Section {i + 1}: Reading, Annotation, and Search", 14),
            ("The text layer on this page is selectable and searchable.", 12),
            ("Paragraphs are intentionally plain so PDF text extraction is deterministic.", 12),
            ("A selected region can be annotated without a reflowable layout.", 12),
            ("Glossa treats each page as a fixed-layout surface.", 12),
        ]
        stream = pdf_text_stream(lines)
        content = pdf.add_stream(b"", stream)
        page = pdf.add(
            f"<< /Type /Page /Parent {pages} 0 R /MediaBox [0 0 612 792] "
            f"/Resources << /Font << /F1 {font} 0 R >> >> /Contents {content} 0 R >>".encode("ascii")
        )
        page_ids.append(page)

    outline = pdf.reserve()
    item1 = pdf.reserve()
    item2 = pdf.reserve()
    pdf.set(
        item1,
        f"<< /Title (Section 1: Reading) /Parent {outline} 0 R /Next {item2} 0 R "
        f"/Dest [{page_ids[0]} 0 R /Fit] >>".encode("ascii"),
    )
    pdf.set(
        item2,
        f"<< /Title (Section 2: Annotation) /Parent {outline} 0 R /Prev {item1} 0 R "
        f"/Dest [{page_ids[1]} 0 R /Fit] >>".encode("ascii"),
    )
    pdf.set(outline, f"<< /Type /Outlines /First {item1} 0 R /Last {item2} 0 R /Count 2 >>".encode("ascii"))
    pdf.set(
        catalog,
        f"<< /Type /Catalog /Pages {pages} 0 R /Outlines {outline} 0 R /PageMode /UseOutlines >>".encode("ascii"),
    )
    kids = " ".join(f"{pid} 0 R" for pid in page_ids)
    pdf.set(pages, f"<< /Type /Pages /Kids [{kids}] /Count {len(page_ids)} >>".encode("ascii"))
    pdf.write(path)


def scanned_page_jpeg(page, total):
    """整页可读的扫描图；未安装 Pillow 时返回 None，回退到纯标准库占位图。"""
    try:
        from PIL import Image, ImageDraw, ImageFont
        title_font = ImageFont.load_default(size=54)
        body_font = ImageFont.load_default(size=34)
        small_font = ImageFont.load_default(size=28)
    except (ImportError, TypeError):
        return None

    width, height = 1224, 1584
    image = Image.new("L", (width, height), 246)
    draw = ImageDraw.Draw(image)
    draw.text((96, 120), "SCANNED DOCUMENT", font=title_font, fill=25)
    draw.text(
        (96, 200),
        f"Page {page} of {total} - image only, no text layer",
        font=small_font,
        fill=70,
    )
    y = 300
    for line in (
        "This page verifies fixed-layout image rendering.",
        "There is no text layer: selection and search return nothing.",
        "Annotations must still work on a rasterized page.",
        "Turning pages keeps the image visible, never a blank sheet.",
        "Zoom and fit-width resample the same source image.",
    ):
        draw.text((96, y), line, font=body_font, fill=40)
        y += 56
    for i in range(8):
        draw.text(
            (96, y + i * 44),
            "Reading, annotation, and search stay on this device.",
            font=body_font,
            fill=55,
        )
    draw.text((96, height - 120), f"SCAN-{page:02d}", font=small_font, fill=90)
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=80)
    return buffer.getvalue()


def build_scanned_pdf(path):
    pdf = PdfBuilder()
    catalog = pdf.reserve()
    pages = pdf.reserve()

    page_ids = []
    total = 4
    for page_number in range(1, total + 1):
        jpeg = scanned_page_jpeg(page_number, total)
        if jpeg is not None:
            image = pdf.add_stream(
                b"/Type /XObject /Subtype /Image /Width 1224 /Height 1584 "
                b"/ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode",
                jpeg,
            )
            stream = b"q 612 0 0 792 0 0 cm /Im0 Do Q\n"
        else:
            width = height = 96
            raw = bytearray()
            for y in range(height):
                for x in range(width):
                    raw.append(200 - (x * 3 + y * 2) % 90)
            import zlib

            image = pdf.add_stream(
                f"/Type /XObject /Subtype /Image /Width {width} /Height {height} "
                f"/ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode".encode("ascii"),
                zlib.compress(bytes(raw), 9),
            )
            stream = b"q 468 0 0 612 72 90 cm /Im0 Do Q\n"
        content = pdf.add_stream(b"", stream)
        page = pdf.add(
            f"<< /Type /Page /Parent {pages} 0 R /MediaBox [0 0 612 792] "
            f"/Resources << /XObject << /Im0 {image} 0 R >> >> /Contents {content} 0 R >>".encode("ascii")
        )
        page_ids.append(page)

    pdf.set(catalog, f"<< /Type /Catalog /Pages {pages} 0 R >>".encode("ascii"))
    kids = " ".join(f"{pid} 0 R" for pid in page_ids)
    pdf.set(pages, f"<< /Type /Pages /Kids [{kids}] /Count {len(page_ids)} >>".encode("ascii"))
    pdf.write(path)


# ---------------------------------------------------------------- TXT


def build_gbk_txt(path):
    parts = []
    for n, title, sentence in (
        (1, "第一章 星图", "星河在屏幕上缓慢旋转，他把坐标抄进本子。"),
        (2, "第二章 潮汐", "潮汐表贴在墙上，每一行都有精确的时刻。"),
        (3, "第三章 归途", "回程的车上，他合上笔记本，窗外的星河被城市灯光冲淡。"),
    ):
        parts.append(title)
        parts.append("")
        for i in range(1, 9):
            parts.append(f"{sentence}这是第 {i} 段，用于验证 GBK 编码识别与手动换编码。")
        parts.append("")
    with open(path, "w", encoding="gbk") as f:
        f.write("\n".join(parts))


# ---------------------------------------------------------------- 大体积


def build_huge_epub(path, target_bytes=50 * 1024 * 1024):
    blob_size = 13 * 1024 * 1024
    rng = random.Random(20261104)
    blobs = [(f"assets/blob{i}.bin", rng.randbytes(blob_size)) for i in range(4)]

    body = "".join(
        f"<p>第 {i} 段：这是一本用于打开性能测试的合成书，正文本身很轻，"
        "体积来自随书附带的二进制资源。</p>" for i in range(1, 21)
    )
    chapters = [
        ("ch1", "ch1.xhtml", chapter_xhtml("第一章 大体积样本", body)),
        ("ch2", "ch2.xhtml", chapter_xhtml("第二章 轻正文", "<p>第二章只有一段正文。</p>")),
    ]
    nav = [("ch1.xhtml", "第一章 大体积样本"), ("ch2.xhtml", "第二章 轻正文")]
    extra_manifest = [
        (f"blob{i}", f"assets/blob{i}.bin", "application/octet-stream") for i in range(4)
    ]
    write_epub(
        path,
        title="五十兆字节样本",
        lang="zh-CN",
        chapters=chapters,
        nav_items=nav,
        extra_manifest=extra_manifest,
        stored_files=blobs,
    )
    size = os.path.getsize(path)
    if size < target_bytes:
        raise RuntimeError(f"大体积 fixture 只有 {size} 字节，未达到 {target_bytes}")


def build_million_char_epub(path, total_chars=1_000_000):
    chapters = []
    nav = []
    per_chapter = total_chars // 20
    base = "星河在屏幕上缓慢旋转，他把坐标抄进本子，观测站的夜里只有设备的风扇声。"
    for c in range(1, 21):
        parts = []
        chars = 0
        index = 0
        while chars < per_chapter:
            index += 1
            sentence = f"第{c}章第{index}段：{base}星河这个词用于搜索计时。"
            parts.append(f"<p>{sentence}</p>")
            chars += len(sentence)
        href = f"ch{c}.xhtml"
        title = f"第{c}章 百万字样本"
        chapters.append((f"ch{c}", href, chapter_xhtml(title, "".join(parts))))
        nav.append((href, title))
    write_epub(path, title="百万字搜索样本", lang="zh-CN", chapters=chapters, nav_items=nav)


# ---------------------------------------------------------------- 入口


def main():
    parser = argparse.ArgumentParser(description="生成一期验收 fixture")
    parser.add_argument("--out", default=DEFAULT_OUT, help="输出目录")
    parser.add_argument("--skip-large", action="store_true", help="跳过 50MB 与百万字样本")
    args = parser.parse_args()

    os.makedirs(args.out, exist_ok=True)
    jobs = [
        ("zh-novel.epub", build_zh_novel),
        ("en-novel.epub", build_en_novel),
        ("rtl.epub", build_rtl_epub),
        ("academic-text.pdf", build_academic_pdf),
        ("scanned.pdf", build_scanned_pdf),
        ("gbk.txt", build_gbk_txt),
        ("footnotes-dense.epub", build_footnotes_epub),
        ("phase2-compile.epub", build_phase2_epub),
        ("huge-50mb.epub", build_huge_epub),
        ("million-chars.epub", build_million_char_epub),
    ]
    for name, builder in jobs:
        if args.skip_large and name in {"huge-50mb.epub", "million-chars.epub"}:
            continue
        path = os.path.join(args.out, name)
        builder(path)
        print(f"{name:24s} {os.path.getsize(path):>10,d} bytes")

    cover = os.path.join(args.out, "cover.png")
    with open(cover, "wb") as f:
        f.write(COVER_BYTES)
    print(f"{'cover.png':24s} {os.path.getsize(cover):>10,d} bytes")
    print("fixtures ready:", args.out)


if __name__ == "__main__":
    main()
