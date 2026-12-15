"""生成阶段 6 发布前测试样本：100 页 PDF、双栏 PDF、扫描版 PDF、大文件 TXT 与 GB18030 TXT。"""
from __future__ import annotations

import os
import random
import re
import zipfile

import pymupdf

ROOT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "testdata")
FONT_PATH = r"C:\Windows\Fonts\simsun.ttc"
FONT_NAME = "china-s"
PAGE_WIDTH = 595
PAGE_HEIGHT = 842


def insert_cjk(page: pymupdf.Page, rect: pymupdf.Rect, text: str, size: float = 10.5) -> None:
    rc = page.insert_textbox(
        rect,
        text,
        fontsize=size,
        fontname=FONT_NAME,
        color=(0.12, 0.12, 0.14),
        lineheight=1.45,
        align=pymupdf.TEXT_ALIGN_LEFT,
    )
    if rc < 0:
        raise RuntimeError(f"文本未完整写入：{rect} rc={rc}")


def make_long_pdf() -> None:
    out = os.path.join(ROOT, "ReadFlow PDF 100页性能样本.pdf")
    doc = pymupdf.open()
    toc = []
    sections = ["阅读与注意力", "工具与习惯", "文本与记忆", "界面与节奏", "技术与人"]
    for section_index, section in enumerate(sections):
        first_page = len(doc)
        for page_index in range(20):
            page = doc.new_page(width=PAGE_WIDTH, height=PAGE_HEIGHT)
            if page_index == 0:
                insert_cjk(
                    page,
                    pymupdf.Rect(56, 96, 539, 210),
                    f"第{section_index + 1}部  {section}\n\n"
                    "这是用于发布前性能验证的长文档。页面数量、目录跳转与分页渲染都在真实窗口中执行。",
                    size=16,
                )
                body_top = 250
            else:
                body_top = 72
            lines = []
            for paragraph in range(6):
                lines.append(
                    f"{page_index + 1}.{paragraph + 1}  阅读不是把文字快速扫过，而是让注意力在句子上停留。"
                    f"第 {section_index + 1} 部第 {page_index + 1} 页的测试段落用于验证滚动、页脚、文本层与进度恢复。"
                )
            insert_cjk(page, pymupdf.Rect(56, body_top, 539, 790), "\n\n".join(lines), size=11)
            page.insert_text((56, 812), f"ReadFlow 性能样本 · {page_index + 1:02d}/20", fontsize=9, fontname="helv")
        toc.append([1, section, first_page + 1])
    doc.set_toc(toc)
    doc.save(out, garbage=3, deflate=True)
    doc.close()
    print(f"{out} {os.path.getsize(out)} bytes")


def make_two_column_pdf() -> None:
    out = os.path.join(ROOT, "ReadFlow PDF 双栏样本.pdf")
    doc = pymupdf.open()
    for page_index in range(4):
        page = doc.new_page(width=PAGE_WIDTH, height=PAGE_HEIGHT)
        page.insert_text((56, 56), f"ReadFlow 双栏排版样本 · 第 {page_index + 1} 页", fontsize=16, fontname=FONT_NAME)
        left = pymupdf.Rect(56, 78, 285, 790)
        right = pymupdf.Rect(310, 78, 539, 790)
        left_text = "\n\n".join(
            f"左栏 {page_index + 1}-{i + 1}：双栏文档需要保持列宽、行距和段落边界。"
            "阅读器不应把两列文字错误地混成一行，文本层仍应覆盖原有位置。"
            for i in range(9)
        )
        right_text = "\n\n".join(
            f"右栏 {page_index + 1}-{i + 1}：目录、缩放与高亮都建立在页面几何之上。"
            "这一段用于检查中文标点、数字与英文混排时的换行。"
            for i in range(9)
        )
        insert_cjk(page, left, left_text, size=10.5)
        insert_cjk(page, right, right_text, size=10.5)
    doc.save(out, garbage=3, deflate=True)
    doc.close()
    print(f"{out} {os.path.getsize(out)} bytes")


def make_scanned_pdf() -> None:
    out = os.path.join(ROOT, "ReadFlow PDF 扫描样本.pdf")
    source = pymupdf.open()
    for page_index in range(3):
        page = source.new_page(width=PAGE_WIDTH, height=PAGE_HEIGHT)
        page.insert_text((70, 82), f"SCANNED SAMPLE  {page_index + 1}", fontsize=18, fontname="helv")
        insert_cjk(
            page,
            pymupdf.Rect(70, 110, 525, 770),
            "这是扫描版 PDF 的模拟页面。\n\n"
            "页面本身是位图，没有可选中的文本层。阅读器应正常显示图像，并明确提示用户："
            "当前文档无法划词、标注或让 AI 引用原文。\n\n"
            "真实扫描件通常还会带有倾斜、噪点和压缩痕迹，本样本保留清晰的图像边缘，"
            "用于验证提示逻辑而不是 OCR 识别率。",
            size=13,
        )
    scanned = pymupdf.open()
    for page in source:
        pix = page.get_pixmap(matrix=pymupdf.Matrix(2, 2), alpha=False)
        image = pix.tobytes("png")
        target = scanned.new_page(width=PAGE_WIDTH, height=PAGE_HEIGHT)
        target.insert_image(target.rect, stream=image)
    scanned.save(out, garbage=3, deflate=True)
    scanned.close()
    source.close()
    print(f"{out} {os.path.getsize(out)} bytes")


def make_large_text() -> None:
    out = os.path.join(ROOT, "ReadFlow TXT 大文件样本.txt")
    rng = random.Random(20261214)
    chunks = []
    for chapter in range(1, 1200):
        chunks.append(f"\n\n第{chapter}章  发布前的长篇阅读\n\n")
        for paragraph in range(14):
            sentence = (
                f"第{chapter}章第{paragraph + 1}段：阅读器需要在真实的长文本中保持连续滚动、目录定位与进度恢复。"
                "这一段包含中文标点、数字 123、英文 ReadFlow 以及较长的逗号分隔内容，用来验证自动换行。"
            )
            chunks.append(sentence + ("这是一个用于填充长度的中性句子。" * rng.randint(1, 3)) + "\n\n")
        if len("".join(chunks).encode("utf-8")) > 4_000_000:
            break
    text = "".join(chunks)
    with open(out, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text)
    print(f"{out} {os.path.getsize(out)} bytes")


def make_gb18030_text() -> None:
    out = os.path.join(ROOT, "ReadFlow TXT GB18030 样本.txt")
    chunks = ["ReadFlow GB18030 编码样本\n\n"]
    for chapter in range(1, 41):
        chunks.append(f"第{chapter}章  GB18030 阅读验证\n\n")
        for paragraph in range(6):
            chunks.append(
                f"第{chapter}章第{paragraph + 1}段：这段文字以 GB18030 编码保存，包含中文、全角标点、数字 2026 与英文 ReadFlow。"
                "导入后应正确显示，不应该出现乱码或替换字符。\n\n"
            )
    text = "".join(chunks)
    with open(out, "wb") as fh:
        fh.write(text.encode("gb18030"))
    print(f"{out} {os.path.getsize(out)} bytes")


def make_markdown_samples() -> None:
    deep = os.path.join(ROOT, "ReadFlow Markdown 深目录样本.md")
    parts = ["# ReadFlow Markdown 深目录样本\n\n这是一份用于验证多级标题、表格与代码块的发布前样本。\n"]
    for index in range(1, 31):
        parts.append(f"## 第{index}节 深度阅读\n\n这一节验证二级标题的目录映射与连续滚动。\n")
        for sub in range(1, 4):
            parts.append(f"### {index}.{sub} 小节标题\n\n小节正文包含中文标点、数字 {index} 与英文 ReadFlow。\n")
        parts.append(
            "| 字段 | 值 |\n| --- | --- |\n"
            f"| 节号 | {index} |\n| 状态 | 可读 |\n\n"
            "```ts\nconst section = 'deep';\n```\n"
        )
    with open(deep, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("".join(parts))

    plain = os.path.join(ROOT, "ReadFlow Markdown 无标题样本.md")
    with open(plain, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(
            "ReadFlow Markdown 无标题样本\n\n"
            "这份文档没有一级标题，用于验证目录回退到“正文”时仍可连续滚动。\n\n"
            "第一段包含中文标点、数字 2026 与英文 ReadFlow，不应出现渲染错误。\n\n"
            "- 列表项一\n- 列表项二\n\n"
            "> 没有标题的文档也应当有稳定的阅读位置。\n"
        )

    large = os.path.join(ROOT, "ReadFlow Markdown 大文档样本.md")
    chunks = ["# ReadFlow Markdown 大文档样本\n\n用于验证长 Markdown 的渲染与滚动。\n"]
    for index in range(1, 401):
        chunks.append(f"## 第{index}节 长文档\n\n")
        for para in range(3):
            chunks.append(
                f"第{index}节第{para + 1}段：连续的 Markdown 段落需要保持标题层级、段落间距与滚动位置。"
                "这一行包含中文、数字与 ReadFlow 英文标识，用来验证自动换行。\n\n"
            )
        if index % 20 == 0:
            chunks.append("| 项目 | 状态 |\n| --- | --- |\n| 长文档 | 通过 |\n\n")
    with open(large, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("".join(chunks))
    for path in (deep, plain, large):
        print(f"{path} {os.path.getsize(path)} bytes")


def rewrite_epub(src: str, dst: str, replacements: dict[str, bytes], removed: set[str]) -> None:
    with zipfile.ZipFile(src, "r") as zin:
        entries = {name: zin.read(name) for name in zin.namelist()}
    entries.update(replacements)
    for name in removed:
        entries.pop(name, None)
    with zipfile.ZipFile(dst, "w") as zout:
        info = zipfile.ZipInfo("mimetype")
        info.compress_type = zipfile.ZIP_STORED
        zout.writestr(info, entries["mimetype"])
        for name, data in entries.items():
            if name == "mimetype":
                continue
            info = zipfile.ZipInfo(name)
            info.compress_type = zipfile.ZIP_DEFLATED
            zout.writestr(info, data)


def make_epub_samples() -> None:
    src = os.path.join(ROOT, "ReadFlow 验证样书.epub")
    with zipfile.ZipFile(src, "r") as zin:
        base = {name: zin.read(name) for name in zin.namelist()}
    opf = base["OEBPS/content.opf"].decode("utf-8")
    nav = base["OEBPS/nav.xhtml"].decode("utf-8")
    ncx = base["OEBPS/toc.ncx"].decode("utf-8")
    chapter1 = base["OEBPS/chapter1.xhtml"].decode("utf-8")

    def titled(text: str, title: str, identifier: str) -> str:
        return (
            text.replace("<dc:title>ReadFlow 验证样书</dc:title>", f"<dc:title>{title}</dc:title>")
            .replace("<docTitle><text>ReadFlow 验证样书</text></docTitle>", f"<docTitle><text>{title}</text></docTitle>")
            .replace("urn:uuid:readflow-spike-0001", identifier)
        )

    # 无封面
    no_cover_opf = titled(opf, "ReadFlow EPUB 无封面样本", "urn:uuid:readflow-release-no-cover")
    no_cover_opf = re.sub(r"\n    <meta name=\"cover\" content=\"cover-image\"/>", "", no_cover_opf)
    no_cover_opf = re.sub(r"\n    <item id=\"cover-image\"[^>]+/>", "", no_cover_opf)
    no_cover_ncx = titled(ncx, "ReadFlow EPUB 无封面样本", "urn:uuid:readflow-release-no-cover")
    rewrite_epub(
        src,
        os.path.join(ROOT, "ReadFlow EPUB 无封面样本.epub"),
        {"OEBPS/content.opf": no_cover_opf.encode("utf-8"), "OEBPS/toc.ncx": no_cover_ncx.encode("utf-8")},
        {"OEBPS/cover.jpg"},
    )

    # 单章
    single_opf = titled(opf, "ReadFlow EPUB 单章样本", "urn:uuid:readflow-release-single")
    single_opf = re.sub(r"\n    <item id=\"c2\"[^>]+/>", "", single_opf)
    single_opf = re.sub(r"\n    <item id=\"c3\"[^>]+/>", "", single_opf)
    single_opf = re.sub(r"\n    <itemref idref=\"c2\"/>", "", single_opf)
    single_opf = re.sub(r"\n    <itemref idref=\"c3\"/>", "", single_opf)
    single_nav = titled(nav, "ReadFlow EPUB 单章样本", "urn:uuid:readflow-release-single")
    single_nav = re.sub(r"\n<li><a href=\"chapter2.xhtml\">.*?</a></li>", "", single_nav)
    single_nav = re.sub(r"\n<li><a href=\"chapter3.xhtml\">.*?</a></li>", "", single_nav)
    single_ncx = titled(ncx, "ReadFlow EPUB 单章样本", "urn:uuid:readflow-release-single")
    single_ncx = re.sub(r"\n<navPoint id=\"n2\".*?</navPoint>", "", single_ncx)
    single_ncx = re.sub(r"\n<navPoint id=\"n3\".*?</navPoint>", "", single_ncx)
    rewrite_epub(
        src,
        os.path.join(ROOT, "ReadFlow EPUB 单章样本.epub"),
        {
            "OEBPS/content.opf": single_opf.encode("utf-8"),
            "OEBPS/nav.xhtml": single_nav.encode("utf-8"),
            "OEBPS/toc.ncx": single_ncx.encode("utf-8"),
        },
        {"OEBPS/chapter2.xhtml", "OEBPS/chapter3.xhtml"},
    )

    # 长章节：1200 段追加到第一章
    long_chapter = chapter1.replace(
        "</body>",
        "".join(
            f"<p>第 {index} 段：长章节用于验证 EPUB iframe 内的连续滚动、位置恢复与选区性能。</p>"
            for index in range(1, 1201)
        )
        + "</body>",
    )
    long_opf = titled(opf, "ReadFlow EPUB 长章节样本", "urn:uuid:readflow-release-long")
    long_ncx = titled(ncx, "ReadFlow EPUB 长章节样本", "urn:uuid:readflow-release-long")
    rewrite_epub(
        src,
        os.path.join(ROOT, "ReadFlow EPUB 长章节样本.epub"),
        {
            "OEBPS/content.opf": long_opf.encode("utf-8"),
            "OEBPS/chapter1.xhtml": long_chapter.encode("utf-8"),
            "OEBPS/toc.ncx": long_ncx.encode("utf-8"),
        },
        set(),
    )

    # 极简元数据
    minimal_opf = titled(opf, "ReadFlow EPUB 极简样本", "urn:uuid:readflow-release-minimal")
    minimal_opf = re.sub(r"\n    <dc:creator>.*?</dc:creator>", "", minimal_opf)
    minimal_opf = re.sub(r"\n    <meta name=\"cover\" content=\"cover-image\"/>", "", minimal_opf)
    minimal_opf = re.sub(r"\n    <item id=\"cover-image\"[^>]+/>", "", minimal_opf)
    minimal_ncx = titled(ncx, "ReadFlow EPUB 极简样本", "urn:uuid:readflow-release-minimal")
    rewrite_epub(
        src,
        os.path.join(ROOT, "ReadFlow EPUB 极简样本.epub"),
        {"OEBPS/content.opf": minimal_opf.encode("utf-8"), "OEBPS/toc.ncx": minimal_ncx.encode("utf-8")},
        {"OEBPS/cover.jpg"},
    )

    for name in ("ReadFlow EPUB 无封面样本.epub", "ReadFlow EPUB 单章样本.epub", "ReadFlow EPUB 长章节样本.epub", "ReadFlow EPUB 极简样本.epub"):
        path = os.path.join(ROOT, name)
        with zipfile.ZipFile(path) as check:
            bad = check.testzip()
        print(f"{path} {os.path.getsize(path)} bytes zip_ok={bad is None}")


if __name__ == "__main__":
    os.makedirs(ROOT, exist_ok=True)
    make_long_pdf()
    make_two_column_pdf()
    make_scanned_pdf()
    make_large_text()
    make_gb18030_text()
    make_markdown_samples()
    make_epub_samples()
