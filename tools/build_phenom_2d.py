#!/usr/bin/env python3
"""
Генератор 2D-спрайтов «Фенома» из ship/ship_side.png для sys3d:
  - phenom_2d_hd.webp      (чистый вырезанный силуэт 1024 px)
  - phenom_2d_emissive.webp (маска ярких белых световых полос)
  - phenom_2d_pixel.webp   (прогон через PixelatorPlus GAME_SPRITE)
Добавляет/обновляет ship_phenom_standee и ship_phenom_sprite в sys3d/data/ships.json.

Запускать через venv с PixelatorPlus:
  D:\neiro\video\anim-lab\.venv\Scripts\python.exe tools/build_phenom_2d.py
"""

import json
import sys
from collections import deque
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = Path(__file__).resolve().parent.parent
SRC_PNG = ROOT / "ship" / "ship_side.png"
OUT_DIR = ROOT / "sys3d" / "assets" / "ships"
SHIPS_JSON = ROOT / "sys3d" / "data" / "ships.json"
SOL_JSON = ROOT / "sys3d" / "data" / "sol.json"

PIXELATOR_SRC = Path(r"D:\neiro\video\anim-lab\source\pixelatorplus\src")
sys.path.insert(0, str(PIXELATOR_SRC))
from core.pipeline import build_shared_palette, run_pipeline  # noqa: E402
import presets as pp_presets  # noqa: E402


def cut_background(im: Image.Image) -> Image.Image:
    """Удаляет внешний однородный фон flood-fill и замкнутые плоские окна фона внутри колец."""
    arr = np.asarray(im.convert("RGBA")).copy()
    h, w = arr.shape[:2]
    rgb = arr[:, :, :3].astype(np.int16)
    bg_col = np.median(np.vstack([rgb[0, :20], rgb[-1, -20:]]), axis=0)
    sat = rgb.max(axis=2) - rgb.min(axis=2)
    dist = np.abs(rgb - bg_col).max(axis=2)

    # 1. Внешний flood-fill от краёв изображения
    is_bg_cand = (dist <= 22) & (sat <= 12)
    bg_mask = np.zeros((h, w), dtype=bool)
    q = deque()
    for x in range(w):
        for y in (0, h - 1):
            if is_bg_cand[y, x] and not bg_mask[y, x]:
                bg_mask[y, x] = True
                q.append((y, x))
    for y in range(h):
        for x in (0, w - 1):
            if is_bg_cand[y, x] and not bg_mask[y, x]:
                bg_mask[y, x] = True
                q.append((y, x))

    while q:
        cy, cx = q.popleft()
        for dy, dx in ((0, 1), (1, 0), (0, -1), (-1, 0)):
            ny, nx = cy + dy, cx + dx
            if 0 <= ny < h and 0 <= nx < w and not bg_mask[ny, nx] and is_bg_cand[ny, nx]:
                bg_mask[ny, nx] = True
                q.append((ny, nx))

    # 2. Замкнутые плоские окна фона между спицами/кольцами
    flat_cand = (~bg_mask) & (dist <= 16) & (sat <= 8)
    lab, ncomp = ndimage.label(flat_cand)
    for cid in range(1, ncomp + 1):
        comp = lab == cid
        if int(comp.sum()) >= 140:
            if float(rgb[comp].std()) < 4.5:
                bg_mask |= comp

    # Мягкая очистка 1-пиксельной светлой каймы на контуре
    dil = ndimage.binary_dilation(bg_mask, iterations=1) & ~bg_mask
    edge_gray = dil & (dist <= 45) & (sat <= 16)
    arr[bg_mask, 3] = 0
    arr[bg_mask, :3] = 0
    arr[edge_gray, 3] = 128

    ys, xs = np.nonzero(arr[:, :, 3] > 20)
    pad = 12
    x0 = max(0, int(xs.min()) - pad)
    y0 = max(0, int(ys.min()) - pad)
    x1 = min(w, int(xs.max()) + pad + 1)
    y1 = min(h, int(ys.max()) + pad + 1)
    return Image.fromarray(arr[y0:y1, x0:x1], mode="RGBA")


def build_emissive_mask(hd_im: Image.Image) -> Image.Image:
    """Выделяет яркие белые световые линии корпуса и колец для HDR Bloom."""
    arr = np.asarray(hd_im.convert("RGBA"))
    rgb = arr[:, :, :3].astype(np.float32)
    alpha = arr[:, :, 3] > 180
    # Почти белые яркие полосы (p99 ~ 212..242, основной металл <= 190)
    luma = rgb.min(axis=2)
    mask = alpha & (luma > 202.0)
    val = np.where(mask, np.clip((luma - 200.0) / 38.0, 0.0, 1.0) * 255.0, 0.0).astype(np.uint8)
    # Оттенки полос: светло-голубой неон
    out = np.stack([
        (val * 0.72).astype(np.uint8),
        (val * 0.92).astype(np.uint8),
        val,
    ], axis=-1)
    return Image.fromarray(out, mode="RGB")


def pixelize_game_sprite(hd_im: Image.Image, px_w: int = 120) -> Image.Image:
    """Прогоняет вырезанный спрайт через реальный PixelatorPlus GAME_SPRITE."""
    px_h = max(16, int(round(px_w * hd_im.height / hd_im.width)))
    small = hd_im.resize((px_w, px_h), Image.Resampling.NEAREST)
    norm_im = np.asarray(small, dtype=np.float32) / 255.0

    preset = next(p for p in pp_presets.PRESETS if p["id"] == "GAME_SPRITE")
    params = dict(pp_presets.EFFECT_BASELINE, **preset["values"])
    params.update(
        use_separate_pixel_count=True,
        pixel_count_x=px_w,
        pixel_count_y=px_h,
        k_num_colors=24,
        downscale_mode="NEAREST",
        sprite_cleanup=True,
        sprite_outline="OUTSIDE",
        sprite_outline_color_mode="SELECTIVE",
        sprite_outline_darken=0.55,
    )
    pal = build_shared_palette([norm_im], params)
    res = run_pipeline(norm_im, params, {"shared_palette": pal})
    arr = np.clip(res["main"] * 255.0 + 0.5, 0, 255).astype(np.uint8)
    if arr.shape[:2] != (px_h, px_w):
        arr = np.asarray(Image.fromarray(arr).resize((px_w, px_h), Image.Resampling.NEAREST))
    return Image.fromarray(arr, mode="RGBA")


def main() -> None:
    if not SRC_PNG.exists():
        raise FileNotFoundError(f"Не найден исходник: {SRC_PNG}")
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    raw = Image.open(SRC_PNG)
    cropped = cut_background(raw)

    hd_w = 1024
    hd_h = max(1, int(round(hd_w * cropped.height / cropped.width)))
    hd_im = cropped.resize((hd_w, hd_h), Image.Resampling.LANCZOS)
    hd_path = OUT_DIR / "phenom_2d_hd.webp"
    hd_im.save(hd_path, "WEBP", quality=90, method=4)

    em_im = build_emissive_mask(hd_im).resize((512, max(1, int(round(512 * hd_h / hd_w)))), Image.Resampling.LANCZOS)
    em_path = OUT_DIR / "phenom_2d_emissive.webp"
    em_im.save(em_path, "WEBP", quality=86, method=4)

    px_im = pixelize_game_sprite(cropped, px_w=120)
    px_path = OUT_DIR / "phenom_2d_pixel.webp"
    px_im.save(px_path, "WEBP", lossless=True, method=4)

    aspect = round(hd_w / hd_h, 4)

    earth_x, earth_y = -9.35, 59.40
    if SOL_JSON.exists():
        sol = json.loads(SOL_JSON.read_text(encoding="utf-8"))
        for b in sol.get("bodies", []):
            if str(b.get("id")) == "3" or b.get("name") == "Земля":
                earth_x = float(b["x"])
                earth_y = float(b["y"])
                break

    standee_rec = {
        "id": "ship_phenom_standee",
        "name": "Феном (стенд)",
        "kind": "standee",
        "role": "Настольная фишка-стенд (2D в 3D-подставке)",
        "sourceMod": "Арт ship/ship_side.png + PixelatorPlus GAME_SPRITE",
        "isShip": True,
        "pos": [round(earth_x - 6.8, 2), 0.0, round(earth_y - 4.5, 2)],
        "length": 5.4,
        "aspect": aspect,
        "bobAmp": 0.0,
        "textureHd": "assets/ships/phenom_2d_hd.webp",
        "texturePixel": "assets/ships/phenom_2d_pixel.webp",
        "textureEmissive": "assets/ships/phenom_2d_emissive.webp",
        "fallbackColor": "#8fa4b8",
        "note": "Карточка стоит вертикально в 3D-подставке на орбите и поворачивается по горизонту к камере.",
    }
    billboard_rec = {
        "id": "ship_phenom_sprite",
        "name": "Феном (2D-маркер)",
        "kind": "billboard",
        "role": "Тактический 2D-маркер (всегда к камере)",
        "sourceMod": "Арт ship/ship_side.png + PixelatorPlus GAME_SPRITE",
        "isShip": True,
        "pos": [round(earth_x + 2.6, 2), 2.3, round(earth_y + 8.6, 2)],
        "length": 4.8,
        "aspect": aspect,
        "bobAmp": 0.05,
        "textureHd": "assets/ships/phenom_2d_hd.webp",
        "texturePixel": "assets/ships/phenom_2d_pixel.webp",
        "textureEmissive": "assets/ships/phenom_2d_emissive.webp",
        "fallbackColor": "#8fa4b8",
        "note": "Всегда смотрит прямо в камеру со всех ракурсов (включая вид сверху), с точкой привязки на эклиптике.",
    }

    data = json.loads(SHIPS_JSON.read_text(encoding="utf-8")) if SHIPS_JSON.exists() else {"ships": []}
    ships = [s for s in data.get("ships", []) if s.get("id") not in ("ship_phenom_standee", "ship_phenom_sprite")]
    ships.extend([standee_rec, billboard_rec])
    SHIPS_JSON.write_text(json.dumps({"ships": ships}, ensure_ascii=False, indent=2), encoding="utf-8")

    print(
        f"[OK] HD={hd_im.size} ({hd_path.stat().st_size//1024} KB), "
        f"Pixel={px_im.size} ({px_path.stat().st_size} B), "
        f"Emissive={em_im.size} ({em_path.stat().st_size//1024} KB), aspect={aspect}"
    )


if __name__ == "__main__":
    main()
