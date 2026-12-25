#!/usr/bin/env python3
"""TRACK DECK(구 DRAMA BOX) 앱 아이콘 생성 — 그라데이션 헤드폰 + 재생 삼각형."""
from PIL import Image, ImageDraw
import pathlib

OUT = pathlib.Path(__file__).resolve().parent.parent / 'icons'
OUT.mkdir(parents=True, exist_ok=True)

S = 1024  # supersample base
TOP = (124, 58, 237)     # violet 7c3aed
BOT = (244, 114, 182)    # rose f472b6


def gradient(size):
    img = Image.new('RGB', (size, size))
    d = ImageDraw.Draw(img)
    for y in range(size):
        t = y / (size - 1)
        c = tuple(int(TOP[i] + (BOT[i] - TOP[i]) * t) for i in range(3))
        d.line([(0, y), (size, y)], fill=c)
    return img


def rounded_mask(size, radius):
    m = Image.new('L', (size, size), 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    return m


base = gradient(S)
mask = rounded_mask(S, int(S * 0.235))
art = Image.new('RGBA', (S, S), (0, 0, 0, 0))
art.paste(base, (0, 0), mask)
d = ImageDraw.Draw(art)

W = (255, 255, 255, 255)
# 헤드폰 밴드 — 두꺼운 호
band_w = int(S * 0.075)
pad = int(S * 0.20)
d.arc([pad, pad, S - pad, S - pad], start=196, end=344, fill=W, width=band_w)
# 이어컵
cup_w, cup_h = int(S * 0.115), int(S * 0.235)
left_x = int(S * 0.155)
right_x = int(S * 0.845) - cup_w
top_y = int(S * 0.475)
for x in (left_x, right_x):
    d.rounded_rectangle([x, top_y, x + cup_w, top_y + cup_h], radius=int(cup_w * 0.5), fill=W)
# 재생 삼각형 (호 안쪽)
cx, cy = S / 2, S * 0.505
tri = int(S * 0.115)
d.polygon([(cx - tri * 0.55, cy - tri), (cx - tri * 0.55, cy + tri), (cx + tri * 0.95, cy)], fill=(255, 255, 255, 255))

for size in (192, 512, 1024, 180):
    img = art.resize((size, size), Image.LANCZOS)
    img.save(OUT / f'icon-{size}.png')
art.resize((180, 180), Image.LANCZOS).save(OUT / 'apple-touch-icon.png')
art.resize((32, 32), Image.LANCZOS).save(OUT / 'favicon-32.png')
art.resize((256, 256), Image.LANCZOS).save(OUT / 'icon-256.png')

svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#7c3aed"/><stop offset="1" stop-color="#f472b6"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="120" fill="url(#g)"/>
  <path d="M126 300a130 130 0 0 1 260 0" fill="none" stroke="#fff" stroke-width="38" stroke-linecap="round"/>
  <rect x="80" y="258" width="59" height="120" rx="29" fill="#fff"/>
  <rect x="373" y="258" width="59" height="120" rx="29" fill="#fff"/>
  <path d="M228 232v96l76-48z" fill="#fff"/>
</svg>
'''
(OUT / 'icon.svg').write_text(svg, encoding='utf-8')
print('done', sorted(p.name for p in OUT.iterdir()))
