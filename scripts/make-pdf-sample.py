"""生成阶段 3 使用的多页 PDF 样本（含两级目录、嵌入中文字体）。"""
import pymupdf

OUT = r"F:\vibeCoding\ReadFlow\testdata\ReadFlow PDF 多页样本.pdf"
FONT_PATH = r"C:\Windows\Fonts\simsun.ttc"
FONT_NAME = "sample-serif"

CHAPTERS = [
    ("第一章 阅读的意义", [
        "阅读是一种安静的力量。它让人从喧闹中抽离，回到自己的内心。",
        "一本好书往往不是被读完的，而是被反复打开的。每一次重读，都会看见新的东西。",
        "阅读的深度，取决于读者愿意停留的时间。",
    ]),
    ("1.1 安静的力量", [
        "安静不是空白，而是把注意力收回来，放在文字与自己的关系上。",
        "当页面不再催促，阅读才真正开始。",
        "慢下来，是阅读给忙碌生活的一次小小反抗。",
    ]),
    ("第二章 技术的发展", [
        "从纸质书到电子墨水屏，再到今天的桌面阅读器，载体在变化，阅读本身没有变。",
        "排版质量决定了长时间阅读的舒适度。字号、行高与字距，是阅读体验的底层参数。",
        "技术应当退到幕后，让内容站到台前。",
    ]),
    ("2.1 载体的变化", [
        "工具会过时，阅读习惯却会留下来。",
        "一个稳定的阅读器，应该记住你停下的地方，而不是要求你重新寻找。",
        "翻页、缩放与目录，是长文档最基本的三种动作。",
    ]),
    ("第三章 未来的想象", [
        "未来的阅读器应当理解上下文，而不是替读者做决定。",
        "人工智能可以解释陌生的概念，但真正的理解仍发生在读者心里。",
        "好的工具，让人忘记工具的存在。",
    ]),
    ("3.1 理解与判断", [
        "信息越多，判断越重要。阅读是训练判断力的一种慢方法。",
        "把一段话读完，再决定是否同意，是数字时代稀缺的耐心。",
        "笔记不是摘抄，而是与作者的一次对话。",
    ]),
    ("第四章 工具与存在", [
        "工具的意义，在于让人更专注于真正想做的事。",
        "阅读器不必炫耀功能，它只需要在需要的时候出现。",
        "合上书之后，留下来的东西，才是阅读的成果。",
    ]),
    ("4.1 尾声", [
        "ReadFlow 的多页 PDF 样本到此结束。",
        "如果位置记忆、目录与缩放都正常，这段文字会在下次打开时继续出现。",
        "感谢阅读。",
    ]),
]

TOC = [
    [1, "第一章 阅读的意义", 1],
    [2, "1.1 安静的力量", 2],
    [1, "第二章 技术的发展", 3],
    [2, "2.1 载体的变化", 4],
    [1, "第三章 未来的想象", 5],
    [2, "3.1 理解与判断", 6],
    [1, "第四章 工具与存在", 7],
    [2, "4.1 尾声", 8],
]


def main():
    doc = pymupdf.open()
    doc.set_metadata({
        "title": "ReadFlow PDF 多页样本",
        "author": "ReadFlow 测试组",
        "creator": "ReadFlow",
        "producer": "PyMuPDF",
    })

    for index, (heading, paragraphs) in enumerate(CHAPTERS, start=1):
        page = doc.new_page(width=595, height=842)
        page.insert_font(fontname=FONT_NAME, fontfile=FONT_PATH)
        page.insert_text((72, 92), heading, fontname=FONT_NAME, fontsize=22, color=(0.15, 0.15, 0.15))
        page.draw_line((72, 108), (523, 108), color=(0.72, 0.76, 0.73), width=0.8)
        y = 150
        for paragraph in paragraphs:
            # 简单折行，样本按固定宽度断行，避免文字溢出页面。
            text = paragraph
            while text:
                chunk, text = text[:30], text[30:]
                page.insert_text((72, y), chunk, fontname=FONT_NAME, fontsize=12, color=(0.2, 0.2, 0.2))
                y += 28
            y += 12
        page.insert_text((72, 800), f"第 {index} 页 / 共 {len(CHAPTERS)} 页", fontname=FONT_NAME, fontsize=9, color=(0.55, 0.55, 0.55))

    doc.set_toc(TOC)
    doc.subset_fonts()
    doc.save(OUT, garbage=4, deflate=True)
    doc.close()
    print(OUT)


if __name__ == "__main__":
    main()
