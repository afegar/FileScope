"""Generate the FileScope application icon.

Dark rounded tile, neon cyan hex scope, bright geometric F, mint data bar.
All coordinates are drawn at 2x and downsampled for clean small sizes.
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
OUT_PNG = ROOT / "build" / "icon.png"
OUT_ICO = ROOT / "build" / "icon.ico"

S = 2048
FINAL = 1024
CX = CY = S // 2

img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

# dark teal-to-obsidian gradient
for y in range(S):
    t = y / (S - 1)
    r = int(3 + 5 * t)
    g = int(9 + 12 * t)
    b = int(13 + 17 * t)
    d.line([(0, y), (S, y)], fill=(r, g, b, 255))

# rounded tile mask
mask = Image.new("L", (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=430, fill=255)
img.putalpha(mask)

# soft inner glows
glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
gd = ImageDraw.Draw(glow)
for radius, alpha, width in ((780, 26, 150), (620, 20, 220), (430, 18, 300)):
    gd.ellipse([CX - radius, CY - radius, CX + radius, CY + radius], outline=(95, 243, 255, alpha), width=width)
glow = glow.filter(ImageFilter.GaussianBlur(120))
img.alpha_composite(glow)

# outer border + inner hairline
d.rounded_rectangle([28, 28, S - 29, S - 29], radius=424, outline=(95, 243, 255, 225), width=18)
d.rounded_rectangle([54, 54, S - 55, S - 55], radius=405, outline=(139, 255, 192, 60), width=5)

# corner HUD brackets
cyan = (95, 243, 255, 235)
mint = (139, 255, 192, 235)
bracket = 168
off = 92
for x, y, sx, sy in (
    (off, off, 1, 1),
    (S - off, off, -1, 1),
    (off, S - off, 1, -1),
    (S - off, S - off, -1, -1),
):
    d.line([(x, y), (x + sx * bracket, y)], fill=cyan, width=14)
    d.line([(x, y), (x, y + sy * bracket)], fill=cyan, width=14)


def hex_points(radius, cx=CX, cy=CY):
    pts = []
    for i in range(6):
        import math
        a = -math.pi / 2 + i * math.pi / 3
        pts.append((cx + math.cos(a) * radius, cy + math.sin(a) * radius))
    return pts


# hex scope: soft neon glow then crisp outline
hex_glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
hg = ImageDraw.Draw(hex_glow)
for radius, width, alpha in ((610, 70, 30), (610, 42, 52), (610, 20, 90)):
    hg.polygon(hex_points(radius), outline=(95, 243, 255, alpha), width=width)
hg.polygon(hex_points(560), fill=(95, 243, 255, 10))
hex_glow = hex_glow.filter(ImageFilter.GaussianBlur(34))
img.alpha_composite(hex_glow)

d.polygon(hex_points(588), outline=(95, 243, 255, 225), width=12)
d.polygon(hex_points(528), outline=(139, 255, 192, 70), width=4)

# diagonal scan line inside the hex
scan = Image.new("RGBA", (S, S), (0, 0, 0, 0))
sd = ImageDraw.Draw(scan)
sd.line([(CX - 470, CY + 330), (CX + 440, CY - 330)], fill=(201, 167, 255, 150), width=7)
sd.line([(CX - 430, CY + 360), (CX + 480, CY - 300)], fill=(95, 243, 255, 60), width=2)
img.alpha_composite(scan.filter(ImageFilter.GaussianBlur(1)))

# geometric F
white = (234, 253, 255, 255)
mint_fill = (139, 255, 192, 255)

# dark separation so the F reads at 16 px
d.rounded_rectangle([CX - 246, CY - 342, CX + 216, CY + 342], radius=34, fill=(2, 8, 11, 210))

# vertical stem + top bar
d.rounded_rectangle([CX - 205, CY - 305, CX - 105, CY + 305], radius=12, fill=white)
d.rounded_rectangle([CX - 205, CY - 305, CX + 175, CY - 205], radius=12, fill=white)
# middle bar in mint
d.rounded_rectangle([CX - 205, CY - 42, CX + 82, CY + 52], radius=12, fill=mint_fill)

# inner accent line + scanning dot
d.line([(CX - 205, CY + 250), (CX - 105, CY + 250)], fill=(95, 243, 255, 255), width=8)
d.ellipse([CX + 205, CY + 268, CX + 237, CY + 300], fill=(255, 176, 46, 255))

# three tiny data ticks at bottom, subtle
for i, color in enumerate(((95, 243, 255, 210), (139, 255, 192, 210), (201, 167, 255, 210))):
    x = CX - 330 + i * 44
    d.line([(x, CY + 390), (x + 28, CY + 390)], fill=color, width=8)

# downsample
img = img.resize((FINAL, FINAL), Image.LANCZOS)
img.save(OUT_PNG)
img.save(
    OUT_ICO,
    format="ICO",
    sizes=[(16, 16), (20, 20), (24, 24), (32, 32), (40, 40), (48, 48), (64, 64), (128, 128), (256, 256)],
)
print(f"icon written: {OUT_PNG} / {OUT_ICO}")
