"""Makes the app's four Inter files from the variable font, with the two letter shapes the website turns on
(cv11, the single-storey a, and ss03, round quotes and commas) built in, because React Native and Android
widgets can't ask a font for them.

Run: python3 -m venv .venv && .venv/bin/pip install fonttools && .venv/bin/python scripts/fonts.py Inter-Variable.ttf
The source is https://ttfunnel.ai/brand-kit/type/Inter-Variable.ttf (SIL Open Font License 1.1).
"""
import sys
from pathlib import Path

from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

OUT = Path(__file__).resolve().parent.parent / "assets" / "fonts"
# Name, weight, optical size. Display is cut for 22 px and up, like the browser does by itself.
FACES = [("Inter-Regular", 400, 14), ("Inter-Medium", 500, 14), ("Inter-SemiBold", 600, 14), ("InterDisplay-SemiBold", 600, 32)]

for name, weight, size in FACES:
    font = instancer.instantiateVariableFont(TTFont(sys.argv[1]), {"wght": weight, "opsz": size})
    gsub = font["GSUB"].table
    swap = {}
    for record in gsub.FeatureList.FeatureRecord:
        if record.FeatureTag in ("cv11", "ss03"):
            for index in record.Feature.LookupListIndex:
                for table in gsub.LookupList.Lookup[index].SubTable:
                    swap.update(getattr(getattr(table, "ExtSubTable", table), "mapping", {}))
    for cmap in font["cmap"].tables:
        for code, glyph in cmap.cmap.items():
            cmap.cmap[code] = swap.get(glyph, glyph)
    family, _, style = name.partition("-")
    for entry in font["name"].names:
        text = {1: f"{family} {style}", 2: "Regular", 3: f"{name};buddysocials", 4: f"{family} {style}", 6: name, 16: family, 17: style}.get(entry.nameID)
        if text:
            entry.string = text
    font.save(OUT / f"{name}.ttf")
    print(name, len(swap), "shapes swapped,", (OUT / f"{name}.ttf").stat().st_size // 1024, "KB")
