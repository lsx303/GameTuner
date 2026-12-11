"""Generate the app icon (PNG + multi-size ICO) with Pillow."""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "runtime"
OUT.mkdir(parents=True, exist_ok=True)

SIZE = 256
image = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
draw = ImageDraw.Draw(image)

# Rounded gradient square (simple vertical blend between two brand colors).
mask = Image.new("L", (SIZE, SIZE), 0)
ImageDraw.Draw(mask).rounded_rectangle([8, 8, SIZE - 8, SIZE - 8], radius=56, fill=255)
gradient = Image.new("RGBA", (SIZE, SIZE))
top = (59, 130, 246)
bottom = (139, 92, 246)
for y in range(SIZE):
    t = y / (SIZE - 1)
    color = tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3)) + (255,)
    ImageDraw.Draw(gradient).line([(0, y), (SIZE, y)], fill=color)
image = Image.composite(gradient, image, mask)
draw = ImageDraw.Draw(image)

# Three sliders with knobs.
white = (255, 255, 255, 255)
for y, x_end, knob_x in [(92, 196, 108), (128, 172, 172), (164, 148, 132)]:
    draw.rounded_rectangle([68, y - 6, x_end, y + 6], radius=6, fill=white)
    draw.ellipse([knob_x - 16, y - 16, knob_x + 16, y + 16], fill=white)

image.save(OUT / "icon.png")
image.save(
    OUT / "icon.ico",
    sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
)
print(f"icon written: {OUT / 'icon.ico'}")
