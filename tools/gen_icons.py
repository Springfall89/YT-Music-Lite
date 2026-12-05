#!/usr/bin/env python3
"""Rasterises the YouTube Music logo (geometry copied from assets/Youtube_Music_icon.svg)
with 16x supersampling. For small sizes the thin white ring is thickened so it stays
crisp instead of turning into a blurry sub-pixel line. Requires: pip install pillow"""
from PIL import Image, ImageDraw
import os
OUT = os.path.join(os.path.dirname(__file__), "..", "src-tauri", "icons")
SS = 16

def render(size, min_ring_px=0.0):
    big = size * SS
    k = big / 176.0
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.ellipse([0, 0, big - 1, big - 1], fill=(255, 0, 0, 255))
    ring_w = max(4.0, min_ring_px * 176.0 / size)          # in 176-unit space
    r_out, r_in = 44 + ring_w / 2, 44 - ring_w / 2          # centred on r=44 like the original
    c = 88 * k
    d.ellipse([c - r_out * k, c - r_out * k, c + r_out * k, c + r_out * k], fill=(255, 255, 255, 255))
    d.ellipse([c - r_in * k, c - r_in * k, c + r_in * k, c + r_in * k], fill=(255, 0, 0, 255))
    d.polygon([(72 * k, 111 * k), (111 * k, 87 * k), (72 * k, 65 * k)], fill=(255, 255, 255, 255))
    return img.resize((size, size), Image.LANCZOS)

def ring_for(size):  # optical correction only below 128px
    return 0.0 if size >= 128 else (2.0 if size >= 32 else 1.5)

os.makedirs(OUT, exist_ok=True)
render(512).save(f"{OUT}/icon.png")
render(256).save(f"{OUT}/128x128@2x.png")
render(128).save(f"{OUT}/128x128.png")
render(32, ring_for(32)).save(f"{OUT}/32x32.png")
render(64, ring_for(64)).save(f"{OUT}/tray.png")
sizes = [16, 24, 32, 48, 64, 128, 256]
imgs = [render(s, ring_for(s)) for s in sizes]
imgs[-1].save(f"{OUT}/icon.ico", format="ICO", sizes=[(s, s) for s in sizes], append_images=imgs[:-1])
print("icons written to", os.path.abspath(OUT))
