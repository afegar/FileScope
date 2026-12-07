"""Generate the FileScope application icon (build-time helper)."""
from PIL import Image, ImageDraw

S = 1024
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

# vertical gradient background
for y in range(S):
    t = y / (S - 1)
    r = int(10 + (18 - 10) * t)
    g = int(16 + (30 - 16) * t)
    b = int(28 + (52 - 28) * t)
    d.line([(0, y), (S, y)], fill=(r, g, b, 255))

# rounded corners mask
mask = Image.new("L", (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=238, fill=255)
img.putalpha(mask)

# subtle inner border
d.rounded_rectangle([7, 7, S - 8, S - 8], radius=232, outline=(96, 136, 205, 110), width=6)

def block(x, y, w, h, color, radius=54):
    d.rounded_rectangle([x, y, x + w, y + h], radius=radius, fill=color)

# four bars, matching the in-app logo
block(148, 168, 302, 222, (79, 140, 255, 255))
block(518, 168, 336, 368, (160, 107, 255, 255))
block(148, 456, 302, 368, (47, 199, 166, 255))
block(518, 590, 336, 222, (255, 176, 46, 255))

img.save("build/icon.png")
img.save(
    "build/icon.ico",
    format="ICO",
    sizes=[(16, 16), (20, 20), (24, 24), (32, 32), (40, 40), (48, 48), (64, 64), (128, 128), (256, 256)],
)
print("icon written")
