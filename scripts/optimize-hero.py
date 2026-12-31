#!/usr/bin/env python3
"""Regenerate the responsive hero image variants from the master WebP.

Usage (Pillow is required, e.g. `pip install pillow`):
    python scripts/optimize-hero.py

The master stays at public/src/assets/images/hero_private_salon_1797639366803.webp.
Outputs are committed under src/assets/images/ and imported through Vite so the
build gives them content-hashed, immutable URLs.

Two art directions are produced from the same master:
  * wide (1376x768, centered) for tablet/desktop viewports;
  * portrait (center-cropped to the mobile hero's 412:860 box) for phones.

The portrait crop is a pure centre crop, so `<picture>` + object-cover/object-center
keeps the same focal framing the wide image would have had under object-cover,
without shipping or scaling a 1540px-wide image for a 412px phone.
"""
from __future__ import annotations

import sys
from pathlib import Path

try:
    from PIL import Image
except ImportError:  # pragma: no cover - developer guidance
    sys.exit("Pillow is required. Install it with: python -m pip install pillow")

ROOT = Path(__file__).resolve().parent.parent
MASTER = ROOT / "public" / "src" / "assets" / "images" / "hero_private_salon_1797639366803.webp"
OUT_DIR = ROOT / "src" / "assets" / "images"
BASENAME = "hero_private_salon_1797639366803"

WIDE_WIDTHS = (480, 768, 1024, 1376)
WIDE_QUALITY = {480: 80, 768: 80, 1024: 80, 1376: 82}
PORTRAIT_WIDTHS = (480, 768, 1080)
PORTRAIT_QUALITY = {480: 80, 768: 80, 1080: 80}
# Rendered mobile hero box measured at 412x860 CSS px; the centre crop mirrors
# object-cover/object-center framing for that box.
PORTRAIT_ASPECT = 412 / 860
EXPECTED_MASTER_SIZE = (1376, 768)


def save_webp(image: Image.Image, path: Path, quality: int) -> None:
    image.save(path, "WEBP", quality=quality, method=6)


def main() -> None:
    if not MASTER.exists():
        sys.exit(f"Master hero image not found: {MASTER}")
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    master = Image.open(MASTER).convert("RGB")
    if master.size != EXPECTED_MASTER_SIZE:
        print(f"warning: master is {master.size}, expected {EXPECTED_MASTER_SIZE}; crop math may need review")
    width, height = master.size
    outputs: list[tuple[str, int, int, int]] = []

    # Wide art direction: preserve the full frame and its 1376:768 aspect ratio.
    for target_width in WIDE_WIDTHS:
        target_height = round(target_width * height / width)
        image = master if target_width == width else master.resize((target_width, target_height), Image.Resampling.LANCZOS)
        name = f"{BASENAME}-{target_width}.webp"
        save_webp(image, OUT_DIR / name, WIDE_QUALITY[target_width])
        outputs.append((name, target_width, target_height, (OUT_DIR / name).stat().st_size))

    # Portrait art direction: centre-crop the master to the mobile hero box aspect.
    crop_width = round(height * PORTRAIT_ASPECT)
    left = (width - crop_width) // 2
    portrait = master.crop((left, 0, left + crop_width, height))
    for target_width in PORTRAIT_WIDTHS:
        target_height = round(target_width * height / crop_width)
        image = portrait.resize((target_width, target_height), Image.Resampling.LANCZOS)
        name = f"{BASENAME}-portrait-{target_width}.webp"
        save_webp(image, OUT_DIR / name, PORTRAIT_QUALITY[target_width])
        outputs.append((name, target_width, target_height, (OUT_DIR / name).stat().st_size))

    print(f"master: {MASTER.relative_to(ROOT)} ({width}x{height})")
    print(f"portrait center crop: x={left}..{left + crop_width} ({crop_width}x{height}, aspect {crop_width / height:.4f})")
    for name, w, h, size in outputs:
        print(f"  {name}: {w}x{h}, {size:,} bytes")
    print(f"wrote {len(outputs)} variants to {OUT_DIR.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
