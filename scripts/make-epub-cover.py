import os
import shutil
import zipfile

ROOT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "testdata")
SRC = os.path.join(ROOT, "ReadFlow 验证样书.epub")
COVER = os.path.join(ROOT, "cover.jpg")
TMP = os.path.join(ROOT, "_cover-build.epub")

with zipfile.ZipFile(SRC, "r") as zin:
    entries = {name: zin.read(name) for name in zin.namelist()}

opf = entries["OEBPS/content.opf"].decode("utf-8")
if "cover-image" not in opf:
    opf = opf.replace(
        "  </metadata>",
        '    <meta name="cover" content="cover-image"/>\n  </metadata>',
    )
    opf = opf.replace(
        "  </manifest>",
        '    <item id="cover-image" href="cover.jpg" media-type="image/jpeg" properties="cover-image"/>\n  </manifest>',
    )

with open(COVER, "rb") as fh:
    cover_bytes = fh.read()

with zipfile.ZipFile(TMP, "w") as zout:
    info = zipfile.ZipInfo("mimetype")
    info.compress_type = zipfile.ZIP_STORED
    zout.writestr(info, entries["mimetype"])
    for name, data in entries.items():
        if name == "mimetype":
            continue
        if name == "OEBPS/content.opf":
            zout.writestr(name, opf.encode("utf-8"))
        else:
            zout.writestr(name, data)
    zout.writestr("OEBPS/cover.jpg", cover_bytes)

shutil.move(TMP, SRC)
with zipfile.ZipFile(SRC, "r") as check:
    names = check.namelist()
    print("entries:", names)
    print("cover present:", "OEBPS/cover.jpg" in names)
    print("size:", os.path.getsize(SRC))
