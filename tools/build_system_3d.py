#!/usr/bin/env python3
"""
Офлайн-генератор 3D-данных и WebP-текстур звёздных систем для карты «Феном».

Читает сейв Stellaris (phenomex303.sav), правила skybox и освещения из модпака
(Merge)_phenome_(1) и текстуры планет/облаков/колец (приоритет модпака над ванилью),
честно декодирует DXT5nm normal maps, сохраняет specular/gloss/night_lights и
записывает JSON-описание системы в sys3d/data/<slug>.json.
"""

import argparse
import colorsys
from collections import Counter
from dataclasses import dataclass
import io
import json
import math
import re
import struct
import subprocess
import tempfile
import shutil
import sys
import zipfile
from pathlib import Path

try:
    import numpy as np
    from PIL import Image
except ImportError as exc:
    sys.exit(f"Нужны Pillow и numpy: {exc}")

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_MOD = Path.home() / "Documents/Paradox Interactive/Stellaris/mod/(Merge)_phenome_(1)"
DEFAULT_SAVE = Path.home() / "Documents/Paradox Interactive/Stellaris/save games/2_1832484322/phenomex303.sav"
DEFAULT_GAME = Path(r"E:\SteamLibrary\steamapps\common\Stellaris")

# Резервный словарь русских названий для Солнечной системы (если ключ не найден в yml)
FALLBACK_NAMES_RU = {
    "PLANET_NAME_FORMAT": "$PARENT$ $NUMERAL$",
    "SUBPLANET_NAME_FORMAT": "$PARENT$$NUMERAL$",
    "ASTEROID_NAME_FORMAT": "$prefix$$suffix$",
    "NAME_Sol": "Солнце",
    "NAME_Mercury": "Меркурий",
    "NAME_Venus": "Венера",
    "NAME_Earth": "Земля",
    "NAME_Luna": "Луна",
    "NAME_Mars": "Марс",
    "NAME_1_Ceres": "Церера",
    "NAME_2_Pallas": "Паллада",
    "NAME_3_Juno": "Юнона",
    "NAME_4_Vesta": "Веста",
    "NAME_Jupiter": "Юпитер",
    "NAME_Io": "Ио",
    "NAME_Europa": "Европа",
    "NAME_Ganymede": "Ганимед",
    "NAME_Callisto": "Каллисто",
    "NAME_Saturn": "Сатурн",
    "NAME_Titan": "Титан",
    "NAME_Uranus": "Уран",
    "NAME_Neptune": "Нептун",
    "NAME_Triton": "Тритон",
    "NAME_134340_Pluto": "Плутон",
    "NAME_136472_Makemake": "Макемаке",
    "NAME_136108_Haumea": "Хаумеа",
    "NAME_20000_Varuna": "Варуна",
}

CLASS_FALLBACK_STEMS = {
    "pc_continental": "gfx/models/planets/continental_02",
    "pc_arid": "gfx/models/planets/arid_02",
    "pc_molten": "gfx/models/planets/uninhabitable/molten/wp_nw_molten_04_2k",
    "pc_toxic": "gfx/models/planets/toxic_01",
    "pc_frozen": "gfx/models/planets/uninhabitable/frozen/wp_nw_frozen_04_2k",
    "pc_barren": "gfx/models/planets/uninhabitable/barren/wp_nw_barren_05_2k",
    "pc_barren_cold": "gfx/models/planets/uninhabitable/barren_cold/wp_nw_cold_barren_05_2k",
    "pc_gas_giant": "gfx/models/planets/gas_giant_05",
    "pc_asteroid": "gfx/models/planets/uninhabitable/barren/wp_nw_barren_05_2k",
    "pc_ice_asteroid": "gfx/models/planets/uninhabitable/frozen/wp_nw_frozen_06_2k",
    "pc_ocean": "gfx/models/planets/ocean_01",
    "pc_gaia": "gfx/models/planets/gaia_01",
    "pc_alpine": "gfx/models/planets/alpine_01",
    "pc_city": "gfx/models/planets/city_planet_01",
}

# В сейве эти карликовые планеты относятся к астероидам, но в 3D нужны сферы.
SOL_DWARF_SURFACES = {
    "NAME_1_Ceres": ("frozen_03_diffuse.dds", "frozen_03_normals.dds", "frozen_03_spec.dds"),
    "NAME_134340_Pluto": (
        "wp_nw_frozen_06_2k_diffuse.dds",
        "wp_nw_frozen_06_2k_normal.dds",
        "wp_nw_frozen_06_2k_specular.dds",
    ),
}

# Терраформированный Марс с зеленью и реальным рельефом (Олимп, долины Маринер, Эллада).
SOL_ENTITY_OVERRIDES = {
    "NAME_Mars": "savannah_planet_mars_entity",
}


def repair_saved_orbits(raw_bodies: list[dict], wall: float = 499.99, min_coorbit_arc: float = 22.0) -> None:
    """Чинит зажатые о границу ±500 координаты сейва и разводит слипшиеся тела на одной орбите."""
    by_id = {b["id"]: b for b in raw_bodies}
    visited = set()

    def unclamp(b: dict) -> None:
        if b["id"] in visited:
            return
        visited.add(b["id"])
        parent = by_id.get(b["moonOf"])
        if parent:
            unclamp(parent)
        orbit = b["orbit"]
        if orbit <= 0:
            return
        px, py = (parent["x"], parent["y"]) if parent else (0.0, 0.0)
        x, y = b["x"], b["y"]
        clamp_x = abs(x) >= wall
        clamp_y = abs(y) >= wall
        if not (clamp_x or clamp_y):
            return
        cur_r = math.hypot(x - px, y - py)
        if abs(orbit - cur_r) <= 1.5:
            return
        if clamp_x and not clamp_y and abs(y - py) < orbit:
            dx = math.copysign(math.sqrt(orbit * orbit - (y - py) ** 2), x)
            b["x"] = round(px + dx, 5)
        elif clamp_y and not clamp_x and abs(x - px) < orbit:
            dy = math.copysign(math.sqrt(orbit * orbit - (x - px) ** 2), y)
            b["y"] = round(py + dy, 5)
        else:
            angle = math.atan2(y - py, x - px) if cur_r > 1e-6 else 0.0
            b["x"] = round(px + math.cos(angle) * orbit, 5)
            b["y"] = round(py + math.sin(angle) * orbit, 5)

    for body in raw_bodies:
        unclamp(body)

    groups: dict[tuple, list[dict]] = {}
    for body in raw_bodies:
        if body["isStar"] or body["isMoon"] or body["orbit"] <= 0:
            continue
        key = (body["moonOf"], round(body["orbit"], 2))
        groups.setdefault(key, []).append(body)

    for (parent_id, _), group in groups.items():
        if len(group) < 2:
            continue
        parent = by_id.get(parent_id)
        px, py = (parent["x"], parent["y"]) if parent else (0.0, 0.0)
        ordered = sorted(group, key=lambda item: math.atan2(item["y"] - py, item["x"] - px))
        n = len(ordered)
        angles = [math.atan2(item["y"] - py, item["x"] - px) for item in ordered]
        radii = [math.hypot(item["x"] - px, item["y"] - py) or item["orbit"] for item in ordered]
        for i in range(n):
            j = (i + 1) % n
            gap = (angles[j] - angles[i]) % math.tau
            r_avg = 0.5 * (radii[i] + radii[j])
            min_angle = min_coorbit_arc / max(r_avg, 1.0)
            if gap < min_angle and n >= 2:
                prev_gap = (angles[i] - angles[(i - 1) % n]) % math.tau
                next_gap = (angles[(j + 1) % n] - angles[j]) % math.tau
                need = min_angle - gap
                if prev_gap >= next_gap:
                    angles[i] -= need
                    target_idx = i
                else:
                    angles[j] += need
                    target_idx = j
                b_adj = ordered[target_idx]
                r_adj = radii[target_idx]
                b_adj["x"] = round(px + math.cos(angles[target_idx]) * r_adj, 5)
                b_adj["y"] = round(py + math.sin(angles[target_idx]) * r_adj, 5)

SYSTEM_ALIASES = {
    "солнце": ("sol", ["Солнце", "NAME_Sol"]),
    "денеб": ("денеб", ["Денеб", "NAME_Deneb"]),
    "предел_федерации": ("предел_федерации", ["Предел Федерации", "NAME_Unique_System_1"]),
    "компас_хора": ("компас_хора", ["Компас Хора", "NAME_Chors_Compass"]),
    "g-ux71": ("g-ux71", ["G-UX71", "?-UX71"]),
}


def system_names(value):
    slug = "_".join(value.lower().split())
    if slug == "sol":
        slug = "солнце"
    return SYSTEM_ALIASES.get(slug, (slug, [value, slug.replace("_", " ")]))


def find_asset(mod_dir: Path, game_dir: Path, rel_paths: str | list[str]) -> Path | None:
    if isinstance(rel_paths, str):
        rel_paths = [rel_paths]
    for base in (mod_dir, game_dir):
        for rel in rel_paths:
            cand = base / rel
            if cand.exists():
                return cand
    return None


def load_ru_localisation(game_dir: Path, mod_dir: Path, keys: set[str]) -> dict[str, str]:
    found = {}
    if not keys:
        return found
    pattern = re.compile(r'^\s*([A-Za-z0-9_.\-]+):\d*\s+"([^"]+)"', re.M)
    for base in (mod_dir / "localisation", game_dir / "localisation"):
        if not base.exists():
            continue
        for yml in base.rglob("*.yml"):
            if "russian" not in yml.name.lower() and "russian" not in str(yml.parent).lower():
                continue
            try:
                txt = yml.read_text(encoding="utf-8-sig", errors="replace")
            except OSError:
                continue
            for m in pattern.finditer(txt):
                k = m.group(1)
                if k in keys and k not in found:
                    val = m.group(2).split("|||", 1)[0].strip()
                    found[k] = val
            if len(found) == len(keys):
                return found
    return found


def extract_block(text: str, start_regex: str) -> str:
    m = re.search(start_regex, text, re.M)
    if not m:
        raise RuntimeError(f"Не найдена секция {start_regex}")
    m_end = re.search(r"^\}\s*\n[a-z_]+=", text[m.start():], re.M)
    return text[m.start(): m.start() + m_end.start()] if m_end else text[m.start():]


def skybox_location(gs: str, sid: str, gx: float, gy: float) -> tuple[float, bool]:
    radius = re.search(r"(?m)^galaxy_radius\s*=\s*([\d.]+)", gs)
    if not radius or float(radius[1]) <= 0:
        raise ValueError("В сейве нет положительного galaxy_radius для выбора фона")
    # Принадлежность системы записана в отдельных секциях nebula верхнего уровня.
    member = re.compile(rf"(?m)^[ \t]*galactic_object\s*=\s*{int(sid)}[ \t]*\r?$")
    in_nebula = any(member.search(m[1]) for m in re.finditer(r"(?ms)^nebula\s*=\s*\{(.*?)^\}", gs))
    return min(1.0, math.hypot(gx, gy) / float(radius[1])), in_nebula


def pick_skybox_dds(world, dist_pct, in_nebula, flags):
    """Первое подходящее galaxy_background того же worldgfx, что и в игре."""
    for _, entry in blocks(world, "galaxy_background"):
        flag = field(entry, "has_star_flag")
        nebula = field(entry, "is_inside_nebula")
        limit = re.search(r"distance_to_core_percent\s*<\s*([\d.]+)", entry)
        if flag and flag not in flags:
            continue
        if nebula and (nebula == "yes") != in_nebula:
            continue
        if limit and dist_pct >= float(limit[1]):
            continue
        if field(entry, "always") == "no":
            continue
        texture = field(entry, "texture")
        if texture:
            return texture
    raise ValueError("В worldgfx не найден подходящий galaxy_background")


def export_cubemap_webp(dds_path: Path, out_dir: Path, size: int = 1024, quality: int = 86, rebuild: bool = False) -> dict[str, str]:
    """Разрезает DDS-кубмапу (DXT5/DXT1) на 6 WebP граней: px, nx, py, ny, pz, nz."""
    out_dir.mkdir(parents=True, exist_ok=True)
    face_names = ["px", "nx", "py", "ny", "pz", "nz"]
    rel_dir = str(out_dir.relative_to(ROOT / "sys3d")).replace("\\", "/")
    result = {fn: f"{rel_dir}/{fn}.webp" for fn in face_names}
    if not rebuild and all((out_dir / f"{fn}.webp").exists() for fn in face_names):
        if all(Image.open(out_dir / f"{fn}.webp").size == (size, size) for fn in face_names):
            return result

    raw = dds_path.read_bytes()
    hdr = bytearray(raw[:128])
    h, w = struct.unpack_from("<II", hdr, 12)
    mips = max(1, struct.unpack_from("<I", hdr, 28)[0])
    fourcc = bytes(hdr[84:88])
    caps2 = struct.unpack_from("<I", hdr, 112)[0]
    if not (caps2 & 0x200):
        raise RuntimeError(f"{dds_path} не является DDS cubemap (caps2={hex(caps2)})")

    block_bytes = 8 if fourcc == b"DXT1" else 16
    face_offset = 0
    mip_w, mip_h = w, h
    for _ in range(mips):
        face_offset += max(1, (mip_w + 3) // 4) * max(1, (mip_h + 3) // 4) * block_bytes
        mip_w = max(1, mip_w // 2)
        mip_h = max(1, mip_h // 2)
    top_bytes = max(1, (w + 3) // 4) * max(1, (h + 3) // 4) * block_bytes

    flags = struct.unpack_from("<I", hdr, 8)[0] & ~0x20000
    struct.pack_into("<I", hdr, 8, flags)
    struct.pack_into("<I", hdr, 28, 1)
    caps1 = struct.unpack_from("<I", hdr, 108)[0] & ~0x400008
    struct.pack_into("<II", hdr, 108, caps1, 0)

    for idx, fn in enumerate(face_names):
        start = 128 + idx * face_offset
        face_dds = bytes(hdr) + raw[start: start + top_bytes]
        im = Image.open(io.BytesIO(face_dds)).convert("RGB")
        if im.size != (size, size):
            im = im.resize((size, size), Image.Resampling.LANCZOS)
        im.save(out_dir / f"{fn}.webp", "WEBP", quality=quality, method=4)
    return result


def data_map_path(path: Path) -> Path:
    # Preserve the URLs of existing lossless maps. Two v311 maps also belong
    # to the frozen Abyss scene, so give their replacements separate URLs.
    alt = path.with_stem(path.stem + "_lossless")
    if path.stem in {"barren_01_normal_2048", "barren_01_spec_2048"} or alt.exists():
        return alt
    return path


def is_lossless_webp(path: Path) -> bool:
    if not path.is_file():
        return False
    with path.open("rb") as stream:
        return stream.read(16)[12:16] == b"VP8L"


def save_rgb(im, dst, level, preserve_blue=False):
    """Use libwebp cwebp from PATH. Never apply near-lossless to flow maps."""
    exe = shutil.which("cwebp")
    if not exe:
        raise FileNotFoundError("Install libwebp cwebp and add it to PATH")
    with tempfile.TemporaryDirectory() as tmp:
        src, result = Path(tmp) / "rgb.png", Path(tmp) / "rgb.webp"
        im.save(src, compress_level=1)
        subprocess.run([exe, "-quiet", "-near_lossless", str(level), "-m", "4",
                        str(src), "-o", str(result)], check=True)
        if preserve_blue:
            with Image.open(result) as encoded:
                rgb = encoded.convert("RGB")
            rgb = Image.merge("RGB", (*rgb.split()[:2], im.getchannel("B")))
            rgb.save(result, "WEBP", lossless=True, exact=True, method=4)
        shutil.copyfile(result, dst)


def convert_dds_webp(
    src: Path,
    dst: Path,
    max_w: int,
    max_h: int,
    rgba: bool = False,
    quality: int = 88,
    check_equirect: bool = True,
    rebuild: bool = False,
    data_map: bool = False,
    premultiply_fade_edges: bool = False,
    packing: str = "",
) -> str:
    dst.parent.mkdir(parents=True, exist_ok=True)
    if rebuild or not dst.exists() or (data_map and not is_lossless_webp(dst)):
        im = Image.open(src).convert("RGBA" if (rgba or premultiply_fade_edges) else "RGB")
        if check_equirect and abs((im.width / max(1, im.height)) - 2.0) > 0.1:
            print(f"[WARN] Не-equirectangular текстура {src.name}: {im.size}")
        if premultiply_fade_edges:
            arr = np.asarray(im, dtype=np.float32)
            alpha = arr[:, :, 3:4] / 255.0
            rgb = arr[:, :, :3] * alpha
            h, w = rgb.shape[:2]
            fx = np.minimum(np.linspace(0.0, 1.0, w, dtype=np.float32),
                            np.linspace(1.0, 0.0, w, dtype=np.float32))
            fy = np.minimum(np.linspace(0.0, 1.0, h, dtype=np.float32),
                            np.linspace(1.0, 0.0, h, dtype=np.float32))
            def smooth01(t):
                u = np.clip(t / 0.14, 0.0, 1.0)
                return u * u * (3.0 - 2.0 * u)
            mask = (smooth01(fy)[:, None] * smooth01(fx)[None, :])[:, :, None]
            rgb = np.clip(np.round(rgb * mask), 0, 255).astype(np.uint8)
            im = Image.fromarray(rgb, mode="RGB")
        if im.width > max_w or im.height > max_h:
            if data_map:
                # A stores gloss, not opacity. Premultiplication would bleed
                # gloss into the other three independent material channels.
                im = Image.merge("RGBA", [band.resize((max_w, max_h), Image.Resampling.BILINEAR)
                                          for band in im.split()])
            else:
                im = im.resize((max_w, max_h), Image.Resampling.LANCZOS)
        elif premultiply_fade_edges and (im.width < max_w or im.height < max_h):
            im = im.resize((max_w, max_h), Image.Resampling.LANCZOS)
        if packing == "nl40":
            save_rgb(im, dst, 40)
        elif packing == "spec":
            values = np.array(im)
            values[:, :, 1:] &= 0xF8  # R keeps the full shoreline mask.
            Image.fromarray(values).save(dst, "WEBP", lossless=True, exact=True, method=4)
        elif packing == "cloud":
            # Keep the tested q82 base, then filter only the polar caps.
            buf = io.BytesIO()
            im.save(buf, "WEBP", quality=quality, method=4)
            cap = smooth_polar_cloud_rgba(np.asarray(Image.open(buf).convert("RGBA")))
            # The same alpha drives the visible layer and its projected shadow.
            packed = io.BytesIO()
            Image.fromarray(cap).save(packed, "WEBP", quality=92, alpha_quality=100,
                                      exact=True, method=4)
            with Image.open(packed) as check:
                if not np.array_equal(np.asarray(check.convert("RGBA"))[:, :, 3], cap[:, :, 3]):
                    raise ValueError(f"Cloud alpha changed during encoding: {dst.name}")
            dst.write_bytes(packed.getvalue())
        else:
            im.save(dst, "WEBP", quality=quality, method=4, lossless=data_map, exact=data_map)
    return str(dst.relative_to(ROOT / "sys3d")).replace("\\", "/")


def convert_normal_dds_webp(
    src: Path,
    dst: Path,
    max_w: int,
    max_h: int,
    quality: int = 88,
    rebuild: bool = False,
    allow_emissive: bool = True,
    flow: bool = False,
) -> tuple[str, bool]:
    """
    Распаковывает DXT5nm normal map Stellaris (standardfuncsgfx.fxh:542-549):
      nx = G * 2 - 1
      ny = -(A * 2 - 1)   (инверсия Y в tangent space под OpenGL/Three.js)
      nz = sqrt(max(0, 1 - nx^2 - ny^2))
    Канал B в исходнике может нести маску самосвечения (emissive, напр. на molten).
    Для светящихся поверхностей сохраняет XY и маску в RGB без потерь.
    Нулевой Alpha уничтожил бы XY в прозрачных пикселях при масштабировании.
    """
    dst.parent.mkdir(parents=True, exist_ok=True)
    im = Image.open(src).convert("RGBA")
    arr = np.asarray(im, dtype=np.uint8)

    r_ch = arr[:, :, 0]
    g_ch = arr[:, :, 1]
    b_ch = arr[:, :, 2]
    a_ch = arr[:, :, 3]

    a_min, a_max = int(a_ch.min()), int(a_ch.max())
    a_mean = float(a_ch.mean())
    b_max = int(b_ch.max())
    b_mean = float(b_ch.mean())

    # True DXT5nm: alpha хранит Y-компоненту (mean ~128, разброс > 12), G хранит X
    is_dxt5nm = (a_mean < 220.0) and ((a_max - a_min) > 12)
    has_emissive = bool(allow_emissive and is_dxt5nm and b_max > 25 and (b_ch > 20).mean() > 0.002)

    if not rebuild and is_lossless_webp(dst):
        with Image.open(dst) as cached:
            if not has_emissive or cached.mode == "RGB":
                return str(dst.relative_to(ROOT / "sys3d")).replace("\\", "/"), has_emissive

    if is_dxt5nm:
        nx = g_ch.astype(np.float32) * (2.0 / 255.0) - 1.0
        ny = -(a_ch.astype(np.float32) * (2.0 / 255.0) - 1.0)
        nz = np.sqrt(np.clip(1.0 - nx * nx - ny * ny, 0.0, 1.0))
        out_r = g_ch
        out_g = 255 - a_ch
        out_b = np.clip(np.rint((nz * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
    else:
        # Обычная RGB/RG-нормалька (напр. gas_giant_01_normal / gas_giant_06_normal с B=0)
        out_r = r_ch
        out_g = g_ch
        if b_mean < 20.0:
            nx = r_ch.astype(np.float32) * (2.0 / 255.0) - 1.0
            ny = g_ch.astype(np.float32) * (2.0 / 255.0) - 1.0
            nz = np.sqrt(np.clip(1.0 - nx * nx - ny * ny, 0.0, 1.0))
            out_b = np.clip(np.rint((nz * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
        else:
            out_b = b_ch

    out_arr = np.stack([out_r, out_g, b_ch if has_emissive else out_b], axis=-1)
    out_im = Image.fromarray(out_arr)

    if out_im.width > max_w or out_im.height > max_h:
        # Downsample tangent-space normals with BILINEAR and renormalize to avoid Lanczos ringing.
        norm_xyz = np.stack([out_r, out_g, out_b], axis=-1).astype(np.float32) * (2.0 / 255.0) - 1.0
        resized_xyz = np.stack([
            np.asarray(Image.fromarray(ch).resize((max_w, max_h), Image.Resampling.BILINEAR))
            for ch in np.moveaxis(norm_xyz, -1, 0)
        ], axis=-1)
        lengths = np.linalg.norm(resized_xyz, axis=-1, keepdims=True)
        resized_xyz /= np.maximum(lengths, 1e-8)
        out_arr = np.clip(np.rint((resized_xyz * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
        if has_emissive:
            out_arr[:, :, 2] = np.asarray(
                Image.fromarray(b_ch).resize((max_w, max_h), Image.Resampling.BILINEAR), dtype=np.uint8
            )
        out_im = Image.fromarray(out_arr)

    if flow:
        out_im.save(dst, "WEBP", quality=quality, method=4, lossless=True)
    else:
        save_rgb(out_im, dst, 30, preserve_blue=has_emissive)
    return str(dst.relative_to(ROOT / "sys3d")).replace("\\", "/"), has_emissive


RING_PROFILES = {
    "large": ("large", 1.42, 2.68),
    "sparse": ("sparse", 1.42, 2.45),
    "small": ("sparse", 1.42, 2.10),
    "thin": ("thin", 1.42, 2.15),
    "low": ("low", 1.35, 2.45),
    "big": ("rare", 1.42, 2.15),
    "rare": ("rare", 1.42, 2.15),
}


def export_ring_asset(mod_dir: Path, game_dir: Path, rings_dir: Path, ring_tag: tuple[str, str] | None, rebuild: bool = False) -> tuple[str, float, float]:
    """Экспортирует текстуру колец из Real Space и возвращает (rel_path, inner_r, outer_r)."""
    rings_dir.mkdir(parents=True, exist_ok=True)
    candidates = []
    if ring_tag:
        num, kind = ring_tag
        tex_kind, inner_r, outer_r = RING_PROFILES.get(kind, ("large", 1.42, 2.68))
        out_name = f"ring_{num}_{kind}.webp"
        candidates.append((f"gfx/models/planets/ring_tiling_{num}_{tex_kind}_diffuse.dds", out_name, inner_r, outer_r))
    candidates.append(("gfx/models/planets/ring_tiling_01_large_diffuse.dds", "ring_01_large.webp", 1.42, 2.68))
    candidates.append(("gfx/models/planets/ring_tiling_diffuse.dds", "ring_01_large.webp", 1.42, 2.68))

    for rel_dds, out_name, inner_r, outer_r in candidates:
        src = find_asset(mod_dir, game_dir, rel_dds)
        if not src:
            continue
        dst = rings_dir / out_name
        if rebuild or not dst.exists():
            im = Image.open(src).convert("RGBA")
            im.save(dst, "WEBP", quality=95, method=4)
        return str(dst.relative_to(ROOT / "sys3d")).replace("\\", "/"), inner_r, outer_r
    raise RuntimeError("Не найдена текстура колец")


def blocks(source, key):
    """Именованные секции Clausewitz, включая вложенные state / event."""
    for match in re.finditer(rf'(?<![\w@.-])({key})\s*=\s*\{{', source):
        depth = 1
        for brace in re.compile(r'"(?:\\.|[^"\\])*"|[{}]').finditer(source, match.end()):
            if brace[0][0] == '"':
                continue
            depth += 1 if brace[0] == '{' else -1
            if not depth:
                yield match[1], source[match.end():brace.start()]
                break


def field(source, key, default=""):
    match = re.search(rf'(?<![\w@.-]){key}\s*=\s*(?:"([^"]+)"|([^"\s{{}},]+))', source)
    return (match[1] or match[2]) if match else default


def section(source, key):
    return next((body for _, body in blocks(source, key)), "")


@dataclass
class SavedName:
    key: str
    literal: bool
    variables: dict[str, "SavedName"]

    def localisation_keys(self):
        if not self.literal:
            yield self.key
        for value in self.variables.values():
            yield from value.localisation_keys()

    def display(self, localisation):
        if self.literal:
            return self.key
        text = localisation.get(self.key) or FALLBACK_NAMES_RU.get(self.key)
        if not text:
            text = self.key.removeprefix("NAME_").replace("_", " ")
        if self.variables:
            values = {key: value.display(localisation) for key, value in self.variables.items()}
            text = re.sub(r"\$([^$]+)\$", lambda token: values.get(token[1], token[0]), text)
        return text


def saved_name(source, default=""):
    variables = {}
    depth = 0
    for token in re.finditer(r'"(?:\\.|[^"\\])*"|[{}]', section(source, "variables")):
        if token[0] == "{":
            if depth == 0:
                start = token.end()
            depth += 1
        elif token[0] == "}":
            depth -= 1
            if depth == 0:
                item = token.string[start:token.start()]
                variables[field(item, "key")] = saved_name(section(item, "value"))

    # A nested variable's literal flag does not apply to the enclosing template.
    header = re.split(r"\bvariables\s*=", source, maxsplit=1)[0]
    return SavedName(field(header, "key", default), field(header, "literal") == "yes", variables)


def game_files(game, mod, folder, pattern):
    """Обходит эффективные файлы в порядке ваниль → модпак."""
    for base in (game, mod):
        for path in sorted((base / folder).rglob(pattern)):
            if base == mod or not (mod / path.relative_to(game)).is_file():
                yield path


def game_text(path):
    return re.sub(r'#.*', '', path.read_text("utf-8-sig", errors="replace"))


def scalar(source, key, default=0.0, variables=None):
    match = re.search(rf'(?<![\w@.-]){key}\s*=\s*\{{?\s*(@\w+|[-+]?(?:\d*\.\d+|\d+))', source)
    if not match:
        return default
    value = match[1]
    return (variables or {}).get(value, default) if value.startswith("@") else float(value)


def local_variables(source):
    return {match[1]: float(match[2]) for match in re.finditer(r'(?m)^\s*(@\w+)\s*=\s*(-?[\d.]+)', source)}


def color_triplet(source, key):
    match = re.search(rf'\b{key}\s*=\s*(hsv)?\s*\{{\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)', source)
    if not match:
        return None
    rgb = tuple(map(float, match.groups()[1:]))
    return colorsys.hsv_to_rgb(*rgb) if match[1] else rgb


def rgb_hex(rgb):
    return "#" + "".join(f"{round(min(1, max(0, c)) * 255):02x}" for c in rgb)


def atmosphere_from(source):
    rgb = color_triplet(source, "atmosphere_color")
    if rgb is None:
        return None
    # В сейве встречаются значения RGB > 1, сохраняем яркость в intensity.
    gain = max(1.0, *rgb)
    return {
        "color": rgb_hex(c / gain for c in rgb),
        "intensity": round(gain * float(field(source, "atmosphere_intensity", "1")), 5),
        "width": float(field(source, "atmosphere_width", "0.5")),
    }


class PlanetAssets:
    """Индекс моделей и карт материалов. Одноимённые файлы модпака замещают игровые."""

    def __init__(self, mod, game):
        self.classes, self.entities, self.textures, self.mesh_scales = {}, {}, {}, {}
        self.variables = {}
        for path in game_files(game, mod, "common/scripted_variables", "*.txt"):
            self.variables.update(local_variables(game_text(path)))
        for path in game_files(game, mod, "common/planet_classes", "*.txt"):
            source = game_text(path)
            for cls, body in blocks(source, r"pc_\w+"):
                self.classes[cls] = body
        for path in game_files(game, mod, "gfx/models/planets", "*.dds"):
            self.textures[path.name.lower()] = path
        for path in game_files(game, mod, "gfx/models/planets", "*.asset"):
            source = game_text(path)
            variables = self.variables | local_variables(source)
            for _, entity in blocks(source, "entity"):
                name = field(entity, "name")
                if name:
                    self.entities[name] = entity
                    self.mesh_scales[name] = scalar(entity, "scale", 1.0, variables)

    def texture(self, name):
        if not name or name in ("nospec.dds", "nonormal.dds", "nodiffuse.dds"):
            return None
        path = self.textures.get(Path(name).name.lower())
        if not path:
            print(f"[WARN] Нет текстуры {name}")
        return path

    def entity(self, b):
        planet_def = self.classes.get(b["planetClass"], "")
        prefix = field(planet_def, "entity")
        # Звёздные классы обычно задают полное имя, планетные — префикс.
        fallback = prefix if prefix.endswith("_entity") else f"{prefix}_entity"
        variant = f'{prefix}_{b["entity"] + 1:02d}_entity'
        name = b["entityName"] or (variant if variant in self.entities else fallback)
        return name, self.entities.get(name, "")

    def resolve(self, b):
        planet_def = self.classes.get(b["planetClass"], "")
        atmosphere = atmosphere_from(planet_def)
        # entity_name переопределяет случайный индекс. В сейве pc_frozen 0..29,
        # а в .asset — frozen_planet_01_entity .. frozen_planet_30_entity.
        name, body = self.entity(b)
        b["entityName"] = name if body else b["entityName"]
        b["atmosphere"] = b["atmosphere"] or atmosphere
        # Уран — повёрнутый контейнер с вложенной сферой.
        if not field(body, "pdxmesh") and field(body, "part1"):
            body = self.entities.get(field(body, "part1"), "")
        layers = {field(s, "name"): s for _, s in blocks(body, "meshsettings")}
        surface = layers.get("planet_geosphereShape", "")
        b["surfaceShader"] = field(surface, "shader")
        diffuse = self.texture(field(surface, "texture_diffuse"))
        normal = self.texture(field(surface, "texture_normal"))
        spec_name = field(surface, "texture_specular")
        b["noSpecular"] = Path(spec_name or "").name.lower() == "nospec.dds"
        spec = self.texture(spec_name)
        # У астероидов материалы находятся в asteroid_01.mesh и _ice_asteroids.gfx.
        if not diffuse and b["planetClass"] in ("pc_asteroid", "pc_ice_asteroid"):
            stem = "ice_asteroids" if b["planetClass"] == "pc_ice_asteroid" else "asteroid"
            diffuse = self.texture(stem + "_diffuse.dds")
        # Внешняя поверхность из barren_planet_01_destroyed.mesh.
        # Разломы и обломки требуют отдельной геометрии, отсутствующей у сферы.
        if not diffuse and field(body, "pdxmesh") == "barren_planet_01_destroyed_mesh":
            diffuse = self.texture("barren_01_diffuse.dds")
            normal = self.texture("barren_01_normal.dds")
            spec = self.texture("barren_01_specular.dds")
        if not diffuse:
            stem = Path(CLASS_FALLBACK_STEMS.get(b["planetClass"], "barren_01")).name
            print(f'[WARN] {b["rawName"]}: {name} без материала, подстановка {stem}')
            diffuse = self.texture(stem + "_diffuse.dds") or self.texture("barren_01_diffuse.dds")
            normal = spec = None
        if not diffuse:
            raise FileNotFoundError(f"Нет материала для {name}")
        clouds = layers.get("clouds_geosphereShape", "")
        if not clouds and field(body, "pdxmesh") == "planet_clouded_mesh":
            # Встроенный материал planet_clouded.mesh при отсутствии переопределения (Марс).
            clouds = "texture_diffuse=clouds_medium_diffuse.dds"
        cloud_map = self.texture(field(clouds, "texture_diffuse"))
        night = self.texture("night_lights.dds") if b["colonized"] else None
        return diffuse.stem.lower().removesuffix("_diffuse"), diffuse, normal, spec, night, cloud_map


class SystemAssets:
    def __init__(self, mod, game, assets_dir, rebuild):
        self.mod, self.game, self.dest, self.rebuild = mod, game, assets_dir, rebuild
        self.worlds, self.classes, self.lights, self.particles = {}, {}, {}, {}
        self.ambient_objects, self.effects, self.particle_types = {}, {}, {}
        self.dust_cache, self.color_grades = {}, {}
        for path in game_files(game, mod, "common/star_classes", "*.txt"):
            self.classes.update(blocks(game_text(path), r"sc_\w+"))
        for path in game_files(game, mod, "gfx/worldgfx", "*.txt"):
            source = game_text(path)
            self.worlds[field(source, "world")] = source
        for path in game_files(game, mod, "gfx/lights", "*.asset"):
            for _, light in blocks(game_text(path), "light"):
                self.lights[field(light, "name")] = light
        for path in game_files(game, mod, "common/ambient_objects", "*.txt"):
            for _, entry in blocks(game_text(path), "ambient_object"):
                self.ambient_objects[field(entry, "name")] = field(entry, "entity")
        # Vanilla stores the small debris emitter with ship wreck models.
        other_entities = self.asset("gfx/models/ships/other/_other_entities.asset")
        effect_files = [other_entities, *game_files(game, mod, "gfx/models/effects", "*.asset")]
        for path in filter(None, effect_files):
            source = game_text(path)
            scale_vars = local_variables(source)
            for _, entry in blocks(source, "entity"):
                name = field(entry, "name")
                if path == other_entities and name != "debris_small_01_entity":
                    continue
                self.effects[name] = (field(entry, "particle"), scalar(entry, "scale", 1, scale_vars))
        for path in game_files(game, mod, "gfx/particles", "*.gfx"):
            for _, entry in blocks(game_text(path), "pdxparticle"):
                self.particle_types[field(entry, "name")] = field(entry, "type")
        for path in game_files(game, mod, "gfx/particles", "*.asset"):
            for _, entry in blocks(game_text(path), "particle"):
                self.particles[field(entry, "name")] = entry

    def asset(self, path):
        return find_asset(self.mod, self.game, path) if path else None

    def texture(self, path, folder, w, h, rgba=False, name=None, premultiply_fade_edges=False):
        src = self.asset(path)
        if not src:
            return None
        return convert_dds_webp(src, self.dest / folder / f"{name or src.stem.lower()}.webp",
                                w, h, rgba=rgba, quality=88, check_equirect=False,
                                rebuild=self.rebuild, premultiply_fade_edges=premultiply_fade_edges)

    def cube(self, path, folder, size, name=None):
        src = self.asset(path)
        if src:
            return export_cubemap_webp(src, self.dest / folder / (name or src.stem.lower()),
                                       size=size, quality=88 if folder == "skybox" and size == 2048 else 84,
                                       rebuild=self.rebuild)
        return None

    def world_for(self, star_class, stars):
        definition = self.classes.get(star_class, "")
        world = field(definition, "class")
        if world not in self.worlds:
            world = stars[0]["planetClass"].removeprefix("pc_")
        if world not in self.worlds:
            raise ValueError(f"Нет worldgfx для {star_class} ({world})")
        return world, self.worlds[world]

    def scene_lut(self, world):
        # RestoreScene samples a 32³ RGB cube laid out as 32 horizontal tiles.
        src = self.asset(field(world, "color_lut"))
        if not src:
            return None
        dest = self.dest / "lut" / (src.stem.lower() + ".png")
        if not dest.exists() or self.rebuild or src.stat().st_mtime > dest.stat().st_mtime:
            with Image.open(src) as lut:
                if lut.size != (1024, 32):
                    raise ValueError(f"Unexpected color LUT dimensions: {src} {lut.size}")
                dest.parent.mkdir(parents=True, exist_ok=True)
                lut.convert("RGB").save(dest, optimize=True)
        return dest.relative_to(self.dest.parent).as_posix()

    def lighting(self, world_key, world, stars):
        light_name = field(world, "system_light", "system_light")
        light = self.lights.get(light_name, "")
        color = section(light, "color")
        primary = max(stars, key=lambda b: (b["planetClass"] == f"pc_{world_key}", b["size"]))
        position = section(light, "position")
        grade = field(world, "color_lut")
        if grade not in self.color_grades:
            grade_src = self.asset(grade)
            tint = "#ffffff"
            if grade_src:
                # Срез нейтрального полутона LUT из restorescene.shader. Нормируем
                # по ярчайшему каналу, чтобы не изменять экспозицию всей сцены.
                with Image.open(grade_src) as image:
                    n = image.height
                    if image.width == n * n:
                        mid = n // 2
                        rgb = image.convert("RGB").getpixel((mid * (n + 1), mid))
                        tint = rgb_hex(c / max(1, *rgb) for c in rgb)
            self.color_grades[grade] = tint
        return {
            "world": world_key,
            "light": light_name,
            "sourceId": primary["id"],
            "sourceOffset": [scalar(position, k) for k in ("x", "y", "z")],
            "starColor": rgb_hex(scalar(color, k, 1) for k in "rgb"),
            "starIntensity": scalar(light, "intensity", 1),
            "backLightColor": rgb_hex(color_triplet(world, "system_back_light_diffuse") or (0, 0, 0)),
            "ambientColor": rgb_hex(color_triplet(world, "ambient") or (0, 0, 0)),
            "cubemapIntensity": scalar(world, "cubemap_intensity"),
            "colorGrade": self.color_grades[grade],
        }

    def particle(self, name):
        return self.particles.get(self.particle_types.get(name, name), "")

    def star(self, body, planets, solar, system_world):
        planet_class = body["planetClass"]
        world_key = planet_class.removeprefix("pc_")
        world = self.worlds.get(world_key, "")
        name, entity = planets.entity(body)
        body["entityName"] = name
        planet_def = planets.classes[planet_class]
        scale = scalar(planet_def, "entity_scale", 20, planets.variables)
        mesh_scale = planets.mesh_scales.get(name, 1.0)
        rgb = atmosphere_from(planet_def) or {"color": "#e6e9ff", "intensity": 1.0}
        body["atmosphere"] = body["atmosphere"] or rgb
        particle_name = field(entity, "particle")
        particle = self.particle(particle_name)
        layers = {field(s, "name").lower(): s for _, s in blocks(particle, "subsystem")}
        surface = layers.get("surface_fire", "")
        flares = layers.get("solar_flares", surface)
        fire_rgb = self.particle_rgb(section(surface, "color")) if surface else rgb["color"]
        flare_rgb = self.particle_rgb(section(flares, "color")) if flares else fire_rgb
        colors = [rgb_hex(value) if (value := color_triplet(world, f"lava_{layer}_color")) is not None
                  else rgb["color"] for layer in ("bright", "hot_stone", "cold_stone")]
        material = {
            "atmosphereColor": rgb["color"],
            "coronaColor": rgb["color"],
            "fireColor": fire_rgb,
            "flareColor": flare_rgb,
            "lavaIntensity": [scalar(world, f"lava_{layer}_intensity", 1.0)
                              for layer in ("bright", "hot_stone", "cold_stone")],
        }
        kind = "star"
        if "black_hole" in world_key:
            kind = "blackHole"
            smoke = layers.get("dust_smoke", "")
            material["coronaColor"] = self.particle_rgb(section(smoke, "color")) if smoke else rgb["color"]
            material["diskTexture"] = self.texture(field(section(smoke, "texture"), "file"), "star", 256, 256,
                                                   premultiply_fade_edges=True)
        elif world_key in ("t_star", "y_star", "l_star"):
            kind = "brownDwarf"
        else:
            for key, source_key, standard in (
                ("lavaNoise", "tex_lava_noise", "lava_noise"),
                ("lavaDiffuse", "tex_lava_diffuse", "lava_d"),
                ("stoneDiffuse", "tex_stone_diffuse", "stone_d"),
            ):
                path = field(world, source_key)
                if path and Path(path).stem != standard:
                    material[key] = (self.cube(path, "star", 256) if key == "lavaNoise"
                                     else self.texture(path, "star", 512, 512))
        if solar:
            # Параметры уже проверенного стенда Солнца, включая его ореол и всполохи.
            material.update(atmosphereColor="#d88c38", coronaColor="#ffc458", flareColor="#ffaa38")
        elif world_key == "m_star" and system_world == "b_star":
            # Розовое свечение M-компаньона в кадрах B-системы. Исходная
            # палитра класса и параметры освещения хранятся отдельно.
            material["emissionTint"] = "#e37dba"
        # Класс и масштаб меша из игры, размер конкретной звезды из сейва.
        # Коэффициент переводит размер базового меша в единицы сцены карты.
        radius = 0.39 * body["size"] * (scale / 20) * (mesh_scale / 1.3)
        return {"entityScale": scale, "meshScale": mesh_scale, "renderRadius": round(radius, 5),
                "starKind": kind, "starColors": colors, "starMaterial": material}

    @staticmethod
    def particle_rgb(source):
        return rgb_hex(scalar(source, axis, 255) / 255 for axis in "xyz")

    def dust_layers(self, entity):
        if entity not in self.dust_cache:
            particle_name, scale = self.effects.get(entity, ("", 1))
            layers = []
            for _, sub in blocks(self.particle(particle_name), "subsystem"):
                tex = section(sub, "texture")
                if field(tex, "shader") != "ParticleAlphaBlend":
                    continue
                size = scalar(sub, "size") * scale * 0.56
                rgba = section(sub, "color")
                alpha = scalar(rgba, "alpha", 255) / 255
                texture = self.texture(field(tex, "file"), "dust", 512, 512, rgba=True)
                if texture and size > 0 and alpha > 0:
                    height = scalar(section(sub, "position"), "y") * scale * 0.56
                    layers.append({"texture": texture, "color": self.particle_rgb(rgba),
                                   "size": round(size, 4), "density": round(alpha, 4),
                                   "height": round(height, 4),
                                   "billboard": field(sub, "billboard") == "yes"})
            self.dust_cache[entity] = layers
        return self.dust_cache[entity]

    def dust(self, system, ambient, world):
        dust = []
        for key in section(system, "ambient_object").split():
            entry = ambient.get(key, "")
            name = field(entry, "data")
            entity = self.ambient_objects.get(name, "")
            layers = self.dust_layers(entity)
            if layers:
                x, y = coords(entry)
                item = {"kind": name, "x": x, "y": y, "layers": layers}
                if self._is_globule_effect(name, entity):
                    item["style"] = "globule"
                dust.append(item)
        center = field(world, "center_entity")
        if layers := self.dust_layers(center):
            item = {"kind": center, "x": 0, "y": 0, "layers": layers}
            if self._is_globule_effect(center, center):
                item["style"] = "globule"
            dust.append(item)
        return dust

    def _is_globule_effect(self, name, entity):
        particle_name, _ = self.effects.get(entity, ("", 1))
        return name.startswith("dark_blue_globule_") or particle_name.startswith("dark_blue_globule_")


def save_records(source, depth):
    tab = "\t" * depth
    return dict(re.findall(rf"(?ms)^{tab}(\d+)=\n{tab}\{{\n(.*?)\n{tab}\}}", source))


def coords(source):
    coord = section(source, "coordinate")
    return round(-scalar(coord, "x"), 5), round(scalar(coord, "y"), 5)


class SaveSnapshot:
    def __init__(self, save_path):
        with zipfile.ZipFile(save_path) as zf:
            self.gs = zf.read("gamestate").decode("utf-8", errors="replace")
        self.systems = save_records(extract_block(self.gs, r"^galactic_object=\s*\{"), 1)
        self.planets = save_records(extract_block(self.gs, r"^planets=\s*\{\s*\n\tplanet=\s*\{"), 2)
        self.ambient = save_records(extract_block(self.gs, r"^ambient_object=\s*\{"), 1)
        pattern = r"^megastructures=\s*\{"
        self.structures = save_records(extract_block(self.gs, pattern), 1) if re.search(pattern, self.gs, re.M) else {}


# Художественная цветокоррекция отдельных сущностей по референсам (отдельно от общих правил).
MANUAL_PLANET_GRADES = {
    ("b_star", "shroud_planet_01_entity"): {
        "atmosphere": {"color": "#8644bb", "width": 0.85},
        "body": {"albedoGain": [1.32, 1.55, 1.8], "hazeReflection": 0.17},
        "clouds": {"albedoGain": [1.6, 1.9, 2.0], "opacity": 0.78},
    },
    ("b_star", "toxic_planet_05_entity"): {
        "atmosphere": {"color": "#9e92e8"},
        "body": {"albedoGain": [0.65, 0.7, 3.6], "normalScale": 5.0, "hazeReflection": 1.35},
        "clouds": {"albedoGain": [0.86, 0.93, 1.55], "whiteMix": 0.12},
    },
}


def grade_planet(body, world):
    """Apply reference-matched linear RGB overrides when present."""
    clouds = body.get("clouds")
    if not clouds or not body.get("atmosphere"):
        return
    override = MANUAL_PLANET_GRADES.get((world, body.get("entityName")))
    if not override:
        return
    if "atmosphere" in override:
        body["atmosphere"].update(override["atmosphere"])
    if "body" in override:
        body.update(override["body"])
    if "clouds" in override:
        clouds.update(override["clouds"])


def normal_amplitude_std(src: Path, max_w: int, max_h: int) -> float:
    """Estimate tangent-space XY std (0..255) from a source DDS normal map at target size."""
    with Image.open(src) as im:
        im = im.convert("RGBA")
        if im.width > max_w or im.height > max_h:
            im = Image.merge("RGBA", [band.resize((max_w, max_h), Image.Resampling.LANCZOS)
                                      for band in im.split()])
        arr = np.asarray(im, dtype=np.uint8)
    r_ch, g_ch, a_ch = arr[:, :, 0], arr[:, :, 1], arr[:, :, 3]
    a_mean = float(a_ch.mean())
    a_span = int(a_ch.max()) - int(a_ch.min())
    is_dxt5nm = (a_mean < 220.0) and (a_span > 12)
    x_ch, y_ch = (g_ch, a_ch) if is_dxt5nm else (r_ch, g_ch)
    return float(max(x_ch.std(), y_ch.std()))


def normal_relief_profile(src: Path | None, max_w: int, max_h: int, *, is_asteroid: bool, pclass: str,
                          surface_shader: str = "") -> float | None:
    """Continuous gain for quiet maps. Leave high-contrast normals at the shader default."""
    if (not src or is_asteroid or surface_shader == "PdxMeshGasGiant"
            or pclass == "pc_gas_giant" or "nonormal" in src.stem.lower()):
        return None
    std = normal_amplitude_std(src, max_w, max_h)
    base, target, ceiling = 1.25, 7.7, 5.0
    # Smooth max of the base gain and the gain required for the target RMS.
    scale = min(ceiling, (base**4 + (target / max(std, 0.5))**4)**0.25)
    return round(scale, 2) if round(scale, 2) > base else None


def smooth_polar_cloud_rgba(arr: np.ndarray, cap_deg: float = 8.0) -> np.ndarray:
    a = arr.copy()
    h, w = a.shape[:2]
    for j in range(round(h * cap_deg / 180)):
        dist = (j + 0.5) * 180 / h
        t = max(0.0, 1.0 - dist / cap_deg)
        t = t * t * (3.0 - 2.0 * t)
        for i in (j, h - 1 - j):
            src_row = a[i].astype(float)
            alpha_row = src_row[:, 3:4] / 255.0
            a_sum = float(alpha_row.sum())
            if a_sum > 1e-3:
                row_avg_rgb = (src_row[:, :3] * alpha_row).sum(axis=0) / a_sum
            else:
                row_avg_rgb = src_row[:, :3].mean(axis=0)
            v = src_row.copy()
            v[:, :3] *= alpha_row
            kernel = np.exp(-2 * np.pi**2 * (np.fft.rfftfreq(w) * min(w, 18 * t / dist))**2)
            line = np.fft.irfft(np.fft.rfft(v, axis=0) * kernel[:, None], n=w, axis=0)
            k = np.clip((dist - 0.15) / 2.5, 0.0, 1.0)
            k = k * k * (3.0 - 2.0 * k)
            line = line * k + v.mean(axis=0) * (1.0 - k)
            out_a = np.clip(line[:, 3:4], 0.0, 255.0)
            valid = out_a[:, 0] >= 1.0
            rgb = np.empty_like(line[:, :3])
            rgb[valid] = line[valid, :3] * (255.0 / out_a[valid])
            rgb[~valid] = row_avg_rgb
            line[:, :3] = np.clip(rgb, 0.0, 255.0)
            line[:, 3:4] = out_a
            a[i] = np.rint(line).clip(0, 255).astype(np.uint8)
    return a


def export_clouds(diffuse, dest, width, rebuild):
    if not diffuse:
        return None
    target = dest / f"{diffuse.stem.lower()}_{width}.webp"
    return {"map": convert_dds_webp(diffuse, target, width, width // 2, rgba=True,
                                    quality=82, rebuild=rebuild, packing="cloud")}


def build_system(slug_ru: str, save_path: Path, mod_dir: Path, game_dir: Path, rebuild: bool = False,
                 *, snapshot=None, catalog=None, visuals=None) -> Path:
    out_slug, name_candidates = system_names(slug_ru)
    sys3d_dir = ROOT / "sys3d"
    assets_dir = sys3d_dir / "assets"

    snapshot = snapshot or SaveSnapshot(save_path)
    catalog = catalog or PlanetAssets(mod_dir, game_dir)
    visuals = visuals or SystemAssets(mod_dir, game_dir, assets_dir, rebuild)

    target_sid, target_body, sys_name = None, None, None
    candidates = {name.casefold() for name in name_candidates}
    for sid, body in snapshot.systems.items():
        k = field(section(body, "name"), "key")
        if k.casefold() in candidates:
            target_sid, target_body, sys_name = sid, body, k
            break

    if not target_body:
        raise RuntimeError(f"Система {slug_ru} не найдена в {save_path}")

    galaxy_coord = section(target_body, "coordinate")
    gx, gy = scalar(galaxy_coord, "x"), scalar(galaxy_coord, "y")
    dist_pct, in_nebula = skybox_location(snapshot.gs, target_sid, gx, gy)
    star_class = field(target_body, "star_class")
    pids = re.findall(r"(?m)^\t\tplanet=(\d+)", target_body)
    colonies = set(section(target_body, "colonies").split())

    # Текстуры и цвета звезды из Stellaris (star_g_class.txt + PixelPdxMeshStar)
    lava_noise_src = find_asset(mod_dir, game_dir, "gfx/worldgfx/lava_noise.dds")
    lava_d_src = find_asset(mod_dir, game_dir, "gfx/worldgfx/lava_d.dds")
    stone_d_src = find_asset(mod_dir, game_dir, "gfx/worldgfx/stone_d.dds")
    flares_src = find_asset(
        mod_dir,
        game_dir,
        ["gfx/particles/rs_sun_flairs.dds", "gfx/particles/sun_flairs.dds"],
    )
    flare_wide_src = find_asset(
        mod_dir,
        game_dir,
        ["gfx/particles/flare_wide.dds", "gfx/particles/flare_wide2.dds"],
    )

    fire_src = find_asset(mod_dir, game_dir, "gfx/particles/fire03_des.dds")
    fire_rel = convert_dds_webp(
        fire_src, assets_dir / "star/fire03_des.webp", 128, 128, rgba=True,
        quality=95, check_equirect=False, rebuild=rebuild
    ) if fire_src else None
    flares_rel = None
    if flares_src:
        flares_rel = convert_dds_webp(
            flares_src, assets_dir / "star/sun_flairs.webp", 512, 512, rgba=True, quality=90, check_equirect=False, rebuild=rebuild
        )
    flare_wide_rel = None
    if flare_wide_src:
        flare_wide_rel = convert_dds_webp(
            flare_wide_src, assets_dir / "star/flare_wide.webp", 512, 128, rgba=True, quality=88, check_equirect=False, rebuild=rebuild
        )

    lens_maps = {}
    for key, name, w, h in (("lensColor", "lenscolor", 256, 1), ("lensDirt", "lensdirt", 960, 540)):
        src = find_asset(mod_dir, game_dir, f"gfx/{name}.dds")
        if src:
            lens_maps[key] = convert_dds_webp(
                src, assets_dir / f"star/{name}.webp", w, h, quality=94,
                check_equirect=False, rebuild=rebuild
            )
    star_material = {
        **lens_maps,
        "lavaNoise": export_cubemap_webp(lava_noise_src, assets_dir / "star/lava_noise", size=256, quality=85, rebuild=rebuild),
        "lavaDiffuse": convert_dds_webp(lava_d_src, assets_dir / "star/lava_d.webp", 512, 512, rgba=False, quality=88, check_equirect=False, rebuild=rebuild),
        "stoneDiffuse": convert_dds_webp(stone_d_src, assets_dir / "star/stone_d.webp", 512, 512, rgba=False, quality=88, check_equirect=False, rebuild=rebuild),
        "flares": flares_rel,
        "surfaceFire": fire_rel,
        "flareWide": flare_wide_rel,
    }

    # Парсим планеты системы
    raw_bodies = []
    name_keys = set()
    for pid in pids:
        pb = snapshot.planets[pid]
        name = saved_name(section(pb, "name"), f"Body {pid}")
        member = re.fullmatch(r"STAR_NAME_(\d+)_OF_\d+", name.key)
        if member:
            name = name.variables.get("NAME", name)
        name_keys.update(name.localisation_keys())
        pclass = field(pb, "planet_class", "pc_barren")
        x, y = coords(pb)
        sz_m = re.search(r"planet_size=(\d+)", pb)
        orb_m = re.search(r"orbit=([\d.]+)", pb)
        moon_of_m = re.search(r"moon_of=(\d+)", pb)
        ring_m = re.search(r"\bhas_rings_(\d+)_(large|sparse|small|thin|low|big|rare)\b", pb)
        ring_tag = (ring_m.group(1), ring_m.group(2)) if ring_m else None
        raw_bodies.append({
            "id": int(pid),
            "rawName": name.key,
            "savedName": name,
            "starMember": int(member[1]) if member else None,
            "planetClass": pclass,
            "entity": int(field(pb, "entity", "0")),
            "entityName": field(pb, "entity_name") or None,
            "atmosphere": atmosphere_from(pb),
            "x": x,
            "y": y,
            "size": int(sz_m.group(1)) if sz_m else 10,
            "orbit": float(orb_m.group(1)) if orb_m else 0.0,
            "isStar": field(catalog.classes.get(pclass, ""), "star") == "yes",
            "isMoon": "is_moon=yes" in pb,
            "moonOf": int(moon_of_m.group(1)) if moon_of_m else None,
            "hasRing": ("has_ring=yes" in pb) or bool(ring_tag),
            "ringTag": ring_tag,
            "colonized": pid in colonies,
            "buildings": len(section(pb, "buildings_cache").split()),
        })

    repair_saved_orbits(raw_bodies)
    stars = [b for b in raw_bodies if b["isStar"]]
    duplicates = Counter(b["rawName"] for b in stars)
    star_index = {b["id"]: i for i, b in enumerate(stars, 1)}
    world_key, world = visuals.world_for(star_class, stars)
    flags = set(re.findall(r"(?m)^\s*(\w+)\s*=", section(target_body, "flags")))
    sky_rel = pick_skybox_dds(world, dist_pct, in_nebula, flags)
    sky_faces = visuals.cube(sky_rel, "skybox", 2048)
    if not sky_faces:
        raise FileNotFoundError(f"Нет текстуры скайбокса {sky_rel}")
    env_rel = field(world, "environment_map")
    env_name = "env_ldr" if Path(env_rel).stem == "cubemap_filtered_ldr" else None
    env_faces = visuals.cube(env_rel, "skybox", 256, env_name)
    lighting = visuals.lighting(world_key, world, stars)
    # The Abyss retains its separate art direction.
    if out_slug != "бездна" and (lut := visuals.scene_lut(world)):
        lighting["colorLut"] = lut
    ru_loc = load_ru_localisation(game_dir, mod_dir, name_keys)

    bodies = []
    for b in raw_bodies:
        rn = b["rawName"]
        pclass = b["planetClass"]
        display_name = b["savedName"].display(ru_loc)
        member = b["starMember"] or (star_index[b["id"]] if b["isStar"] and duplicates[rn] > 1 else None)
        if member and len(stars) > 1:
            display_name += f" {chr(ord('A') + member - 1)}"
        dwarf_surface = SOL_DWARF_SURFACES.get(rn) if out_slug == "sol" else None
        is_asteroid = "asteroid" in pclass

        clouds = None
        relief = None
        band_relief = None
        star = visuals.star(b, catalog, out_slug == "sol", world_key) if b["isStar"] else {}
        if b["isStar"] and star["starKind"] != "brownDwarf":
            tex_rel = None
            normal_rel = None
            spec_rel = None
            night_rel = None
            normal_emissive = False
            has_water_mask = False
            city_traffic_rel = None
            entity_scale = star["entityScale"]
        else:
            if pclass == "pc_gas_giant":
                entity_scale = 14.0
            elif is_asteroid and not dwarf_surface:
                entity_scale = 1.5
            else:
                entity_scale = 11.0
            if out_slug == "sol" and rn in SOL_ENTITY_OVERRIDES:
                b["entityName"] = SOL_ENTITY_OVERRIDES[rn]
            tex_slug, diff_src, norm_src, spec_src, night_src, cloud_map = catalog.resolve(b)
            if dwarf_surface:
                diff_src, norm_src, spec_src = (catalog.texture(name) for name in dwarf_surface)
                if not all((diff_src, norm_src, spec_src)):
                    raise FileNotFoundError(f"Неполный материал для {rn}: {dwarf_surface}")
                for src in (diff_src, norm_src, spec_src):
                    with Image.open(src) as image:
                        if image.width != 2 * image.height:
                            raise ValueError(f"{rn}: карта {src.name} имеет размер {image.size}, ожидается 2:1")
                tex_slug = diff_src.stem.lower().removesuffix("_diffuse")
            if is_asteroid and not dwarf_surface:
                max_w, max_h = 2048, 2048
            else:
                max_w, max_h = 2048, 1024
            # The frozen Abyss scene still uses the original barren_01 colour.
            suffix = "_nl40" if tex_slug == "barren_01" else ""
            tex_rel = convert_dds_webp(
                diff_src, assets_dir / "planets" / f"{tex_slug}_{max_w}{suffix}.webp",
                max_w, max_h, check_equirect=not is_asteroid or bool(dwarf_surface),
                rebuild=rebuild, packing="nl40"
            )

            normal_rel = None
            normal_emissive = False
            surf_shader = b.get("surfaceShader") or ""
            relief = normal_relief_profile(
                norm_src, max_w, max_h, is_asteroid=is_asteroid, pclass=pclass, surface_shader=surf_shader
            )
            if norm_src and "nonormal" not in norm_src.stem.lower():
                norm_slug = norm_src.stem.replace("_normals", "").replace("_normal", "").lower()
                normal_rel, normal_emissive = convert_normal_dds_webp(
                    norm_src, data_map_path(assets_dir / "planets" / f"{norm_slug}_normal_{max_w}.webp"),
                    max_w, max_h, rebuild=rebuild, flow=surf_shader in ("PdxMeshGasGiant", "PdxMeshMoltenPlanet")
                )
            # Газовые гиганты без карты нормалей (или с nonormal.dds) получают мягкое затенение полос по diffuse (приближение).
            if pclass == "pc_gas_giant" and not normal_rel and surf_shader != "PdxMeshGasGiant":
                band_relief = 2.4

            spec_rel = None
            has_water_mask = False
            if spec_src:
                spec_slug = spec_src.stem.replace("_specular", "").replace("_spec", "").lower()
                spec_rel = convert_dds_webp(
                    spec_src, data_map_path(assets_dir / "planets" / f"{spec_slug}_spec_{max_w}.webp"),
                    max_w, max_h, rgba=True, data_map=True, rebuild=rebuild, packing="spec"
                )
                if pclass not in ("pc_molten", "pc_city"):
                    with Image.open(spec_src) as spec_im:
                        spec_r = np.asarray(spec_im.convert("RGBA").getchannel("R"), dtype=np.uint8)
                        has_water_mask = bool((spec_r < 25).mean() > 0.01 and (spec_r > 230).mean() > 0.01)

            if dwarf_surface:
                for path in (tex_rel, normal_rel, spec_rel):
                    with Image.open(ROOT / "sys3d" / path) as image:
                        if image.size != (2048, 1024):
                            raise ValueError(f"{rn}: карта {path} имеет размер {image.size}, ожидается 2048×1024")

            city_traffic_rel = None
            if pclass == "pc_city":
                traffic_src = find_asset(mod_dir, game_dir, ["gfx/particles/planet_surface_ships.dds"])
                if traffic_src:
                    traffic_dst = assets_dir / "planets" / "city_surface_ships.webp"
                    traffic_dst.parent.mkdir(parents=True, exist_ok=True)
                    if rebuild or not traffic_dst.exists() or not is_lossless_webp(traffic_dst):
                        with Image.open(traffic_src) as traffic_im:
                            traffic_im.convert("RGBA").save(traffic_dst, "WEBP", quality=88, method=4, lossless=True, exact=True)
                    city_traffic_rel = str(traffic_dst.relative_to(ROOT / "sys3d")).replace("\\", "/")

            night_rel = None
            if night_src:
                night_rel = convert_dds_webp(
                    night_src, assets_dir / "planets/night_lights_2048.webp", 2048, 1024, rgba=True, quality=88, check_equirect=True, rebuild=rebuild
                )

            clouds = export_clouds(cloud_map, assets_dir / "clouds", max_w, rebuild)
            if clouds:
                clouds["opacity"] = 0.9 if pclass == "pc_continental" else 0.65
                clouds["speed"] = 0.042
                if "purple" in cloud_map.stem.lower():
                    # PdxMeshClouds использует исходный RGB, без подмешивания белого.
                    clouds.update(whiteMix=0.0, opacity=0.90)

        ring_rel, ring_inner, ring_outer = (
            export_ring_asset(mod_dir, game_dir, assets_dir / "rings", b["ringTag"], rebuild=rebuild)
            if b["hasRing"] else (None, None, None)
        )
        ring_num, ring_kind = b["ringTag"] if b["ringTag"] else (None, None)
        ring_extra = {}
        if ring_rel:
            ring_extra["ringInner"] = ring_inner
            ring_extra["ringOuter"] = ring_outer
            if ring_num == "02":
                ring_extra["ringTint"] = "#c8eeff"
            if ring_kind in ("low", "thin"):
                ring_extra["ringBrightness"] = 2.8
                ring_extra["ringAlphaPow"] = 0.48
            if ring_kind == "low":
                ring_extra["ringFlipV"] = True

        bodies.append({
            "id": b["id"],
            "name": display_name,
            "rawName": rn,
            "planetClass": pclass,
            **({"spherical": True, "isDwarfPlanet": True} if dwarf_surface else {}),
            "size": b["size"],
            "entityScale": entity_scale,
            "orbit": b["orbit"],
            "x": b["x"],
            "y": b["y"],
            "isStar": b["isStar"],
            "isMoon": b["isMoon"],
            "moonOf": b["moonOf"],
            "hasRing": b["hasRing"],
            "texture": tex_rel,
            **({"surfaceShader": b["surfaceShader"]} if b.get("surfaceShader") else {}),
            **({"bandRelief": band_relief} if band_relief else {}),
            "normalMap": normal_rel,
            "normalHasEmissive": normal_emissive,
            **({"emissiveChannel": "b"} if normal_emissive else {}),
            "specularMap": spec_rel,
            **({"hasWaterMask": True} if has_water_mask else {}),
            **({"cityTrafficTex": city_traffic_rel} if city_traffic_rel else {}),
            **({"noSpecular": True} if b.get("noSpecular") and not spec_rel else {}),
            "nightLights": night_rel,
            **({"colonized": True, "buildings": b["buildings"]} if b["colonized"] else {}),
            **star,
            "clouds": clouds,
            "atmosphere": b["atmosphere"],
            "entity": b["entity"],
            "entityName": b["entityName"],
            "ringTexture": ring_rel,
            **ring_extra,
        })
        if not b["isStar"] and relief and normal_rel:
            bodies[-1]["normalScale"] = relief
        grade_planet(bodies[-1], world_key)

    # The ruined test site has no planet ID. Only anchor it when the save
    # places it exactly at a broken world. Never guess a host by proximity.
    for sid in section(target_body, "megastructures").split():
        record = snapshot.structures.get(sid, "")
        kind = field(record, "type")
        if kind not in ("macro_test_site_ruined", "yggdrasil_orchid_3"):
            continue
        host = field(record, "planet")
        for body in bodies:
            if str(body["id"]) == host or (
                kind == "macro_test_site_ruined" and host == "4294967295"
                and body["planetClass"] == "pc_broken" and (body["x"], body["y"]) == coords(record)
            ):
                body["structure"] = kind
                break

    belt_defs = section(target_body, "asteroid_belts")
    belts = [{"radius": float(radius), "width": 18, "type": kind}
             for kind, radius in re.findall(r'type="([^"]+)"\s+inner_radius=([\d.]+)', belt_defs)]

    out_data = {
        "systemId": int(target_sid),
        "slug": out_slug,
        "name": sys_name,
        "starClass": star_class,
        "galaxyCoord": [gx, gy],
        "distanceToCorePercent": round(dist_pct, 4),
        "inNebula": in_nebula,
        "skybox": sky_faces,
        "envMap": env_faces,
        "lighting": lighting,
        "starMaterial": star_material,
        "dust": visuals.dust(target_body, snapshot.ambient, world),
        "belts": belts,
        "bodies": bodies,
    }

    data_path = sys3d_dir / "data" / f"{out_slug}.json"
    data_path.parent.mkdir(parents=True, exist_ok=True)
    data_path.write_text(json.dumps(out_data, ensure_ascii=False, indent=2), encoding="utf-8")
    return data_path


def build_previews(systems, mod, game, rebuild):
    """Derive small maps from the shipped materials, including the frozen Abyss."""
    base = ROOT / "sys3d"
    maps, skies = {}, set()
    for path in systems:
        system = json.loads(path.read_text("utf-8"))
        if system.get("skybox"):
            skies.add(Path(system["skybox"]["px"]).parent)
        if system.get("belts"):
            for name in ("asteroid", "ice_asteroids"):
                maps[f"assets/planets/{name}_2048.webp"] = "texture"
        for body in system["bodies"]:
            for key in ("texture", "normalMap", "specularMap", "nightLights", "cloud"):
                rel = (body.get("clouds") or {}).get("map") if key == "cloud" else body.get(key)
                if not rel:
                    continue
                kind = key
                if key == "normalMap":
                    if body.get("surfaceShader") in ("PdxMeshGasGiant", "PdxMeshMoltenPlanet"):
                        kind = "flow"
                    elif body.get("normalHasEmissive"):
                        kind = "emissive"
                if maps.setdefault(rel, kind) != kind:
                    raise ValueError(f"Inconsistent material usage: {rel}")
    for folder in sorted(skies):
        src = next(p / "gfx/map" / (folder.name + ".dds") for p in (mod, game)
                   if (p / "gfx/map" / (folder.name + ".dds")).is_file())
        export_cubemap_webp(src, base / folder, 2048, 88, rebuild)
        export_cubemap_webp(src, base / "preview" / folder, 512, 86, rebuild)
    for rel, kind in sorted(maps.items()):
        src, dst = base / rel, base / "preview" / rel
        if not rebuild and dst.exists() and dst.stat().st_mtime_ns >= src.stat().st_mtime_ns:
            continue
        dst.parent.mkdir(parents=True, exist_ok=True)
        with Image.open(src) as im:
            size = (256, round(256 * im.height / im.width))
            if kind in ("normalMap", "emissive"):
                n = np.asarray(im.convert("RGB"), dtype=np.float32) / 127.5 - 1
                if kind == "emissive":
                    blue = im.getchannel("B").resize(size, Image.Resampling.BILINEAR)
                    n[:, :, 2] = np.sqrt(np.maximum(0, 1 - np.sum(n[:, :, :2] ** 2, axis=2)))
                small = np.stack([np.asarray(Image.fromarray(ch).resize(size, Image.Resampling.BILINEAR))
                                  for ch in np.moveaxis(n, -1, 0)], axis=-1)
                small /= np.maximum(np.linalg.norm(small, axis=2, keepdims=True), 1e-8)
                result = Image.fromarray(np.uint8(np.clip(np.rint((small + 1) * 127.5), 0, 255)))
                if kind == "emissive":
                    result = Image.merge("RGB", (*result.split()[:2], blue))
            elif kind in ("flow", "specularMap", "nightLights"):
                # Resize data channels independently, including RGB under zero alpha.
                result = Image.merge(im.mode, [ch.resize(size, Image.Resampling.BILINEAR) for ch in im.split()])
            else:
                result = im.resize(size, Image.Resampling.LANCZOS)
            result.save(dst, "WEBP", lossless=True, exact=True, method=4)
    print(f"Preview maps: {len(maps)}, skyboxes: {len(skies)}", flush=True)


def main():
    ap = argparse.ArgumentParser(description="Сборка 3D-данных и WebP-текстур системы из сейва Stellaris")
    ap.add_argument("--system", default="солнце", help="Название или слаг системы (по умолчанию солнце)")
    ap.add_argument("--all", action="store_true", help="Собрать все системы из sys3d/data/manifest.json")
    ap.add_argument("--previews-only", action="store_true", help="Обновить фоны и превью по готовым JSON")
    ap.add_argument("--save", type=Path, default=DEFAULT_SAVE)
    ap.add_argument("--mod", type=Path, default=DEFAULT_MOD)
    ap.add_argument("--game", type=Path, default=DEFAULT_GAME)
    ap.add_argument("--rebuild", action="store_true", help="Пересобрать существующие WebP-ассеты")
    args = ap.parse_args()

    data_dir = ROOT / "sys3d/data"
    manifest = json.loads((data_dir / "manifest.json").read_text("utf-8"))
    if args.previews_only:
        build_previews([data_dir / f for f in manifest.values()], args.mod, args.game, args.rebuild)
        return
    if args.all:
        snapshot = SaveSnapshot(args.save)
        planets = PlanetAssets(args.mod, args.game)
        visuals = SystemAssets(args.mod, args.game, ROOT / "sys3d/assets", args.rebuild)
        for slug, filename in manifest.items():
            if slug == "бездна":  # frozen scene, only rebuild it explicitly
                continue
            path = build_system(slug, args.save, args.mod, args.game, args.rebuild,
                                snapshot=snapshot, catalog=planets, visuals=visuals)
            if path.name != filename:
                raise ValueError(f"{slug}: собрано {path.name}, в manifest указано {filename}")
            print(f"Built 3D system JSON: {path.name}", flush=True)
        build_previews([data_dir / f for f in manifest.values()], args.mod, args.game, args.rebuild)
    else:
        path = build_system(args.system, args.save, args.mod, args.game, rebuild=args.rebuild)
        print(f"Built 3D system JSON: {path}")
        build_previews([path], args.mod, args.game, args.rebuild)


if __name__ == "__main__":
    main()
