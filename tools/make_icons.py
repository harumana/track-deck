#!/usr/bin/env python3
"""TRACK DECK 앱 아이콘 생성 — 새 공식 아이콘(라벤더 그레이 + 화이트 헤드폰·겹친 덱 카드·뮤트 퍼플 파형).

원본: downloads/track_deck/combo3_lavender.png (1024×1024 풀블리드 RGB)
사용: python3 tools/make_icons.py [원본.png]
  · 원본을 주면 icons/icon-1024.png(마스터)로 저장한 뒤 모든 크기를 다시 만든다
  · 원본을 안 주면 이미 저장된 icons/icon-1024.png를 마스터로 쓴다
  · 모든 PNG는 풀블리드 RGB(투명 알파 없음) — iOS apple-touch-icon 규칙과 동일
  · maskable 은 중앙 심볼이 잘리지 않게 라벤더 그레이 배경으로 여백을 두고 패딩
  · icon.svg 는 512 PNG를 data URI로 품은 SVG (벡터 재현이 불가능한 래스터 아트)
"""
import base64
import pathlib
import sys
from PIL import Image

OUT = pathlib.Path(__file__).resolve().parent.parent / 'icons'
OUT.mkdir(parents=True, exist_ok=True)

MASTER = OUT / 'icon-1024.png'


def hexcolor(rgb):
    return '#%02X%02X%02X' % tuple(int(round(v)) for v in rgb)


def load_master():
    src_arg = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else None
    if src_arg:
        src = Image.open(src_arg).convert('RGB')
        if src.size != (1024, 1024):
            raise SystemExit(f'원본은 1024×1024여야 해요: {src.size}')
        src.save(MASTER, optimize=True)
    if not MASTER.exists():
        raise SystemExit('icons/icon-1024.png 마스터가 없어요 — 원본 경로를 넘겨 주세요')
    return Image.open(MASTER).convert('RGB')


def border_color(master, band=8):
    """원본 가장자리 실측 배경색(라벤더 그레이) — maskable 패딩 색."""
    px = master.load()
    w, h = master.size
    rs = gs = bs = n = 0
    for x in range(0, w, 4):
        for y in list(range(band)) + list(range(h - band, h)):
            r, g, b = px[x, y]
            rs += r; gs += g; bs += b; n += 1
    for y in range(0, h, 4):
        for x in list(range(band)) + list(range(w - band, w)):
            r, g, b = px[x, y]
            rs += r; gs += g; bs += b; n += 1
    return (rs / n, gs / n, bs / n)


master = load_master()
bg = border_color(master)
bg_hex = hexcolor(bg)

# ── 기본 아이콘 크기 (풀블리드 RGB · LANCZOS) ─────────────────────────────
for size in (180, 192, 256, 512):
    master.resize((size, size), Image.LANCZOS).save(OUT / f'icon-{size}.png', optimize=True)

# iOS 홈 화면 아이콘 — 투명 알파 없이 풀블리드 RGB
master.resize((180, 180), Image.LANCZOS).save(OUT / 'apple-touch-icon.png', optimize=True)

# 브라우저 탭 파비콘
master.resize((32, 32), Image.LANCZOS).save(OUT / 'favicon-32.png', optimize=True)

# ── maskable 512 ────────────────────────────────────────────────────────
# 원본 심볼의 최대 반경은 1024 기준 390px(중심에서) — 512로 줄이면 195px.
# Android 원형 마스크의 보이는 영역(72/108) 안에 들어오게 86%로 줄여 중앙 배치.
M = 512
scale = 0.86
inner = int(round(M * scale))
art = master.resize((inner, inner), Image.LANCZOS)
maskable = Image.new('RGB', (M, M), tuple(int(round(v)) for v in bg))
off = (M - inner) // 2
maskable.paste(art, (off, off))
maskable.save(OUT / 'icon-maskable-512.png', optimize=True)

# ── icon.svg — 512 PNG를 data URI로 품는다 ──────────────────────────────
b64 = base64.b64encode((OUT / 'icon-512.png').read_bytes()).decode('ascii')
svg = f'''<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 512 512" width="512" height="512">
  <title>TRACK DECK</title>
  <image width="512" height="512" href="data:image/png;base64,{b64}"/>
</svg>
'''
(OUT / 'icon.svg').write_text(svg, encoding='utf-8')

print('done', bg_hex)
for p in sorted(OUT.iterdir()):
    im = Image.open(p) if p.suffix == '.png' else None
    print(f'  {p.name:24s} {p.stat().st_size:8d}B' + (f'  {im.size[0]}x{im.size[1]} {im.mode}' if im else ''))
