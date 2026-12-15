#!/usr/bin/env python3
"""
Офлайн-генератор 3D-данных и WebP-текстур звёздных систем для карты «Феном».

Читает сейв Stellaris (phenomex303.sav), правила skybox из модпака и текстуры
планет/облаков/колец из модпака и ванильной игры, конвертирует в WebP и
сохраняет JSON-описание системы в sys3d/data/<slug>.json.
"""

import argparse
import colorsys
import io
import json
import math
import re
import struct
import sys
import zipfile
from pathlib import Path

try:
    from PIL import Image
except ImportError:
    sys.exit("Нужен Pillow: pip install pillow")

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_MOD = Path.home() / "Documents/Paradox Interactive/Stellaris/mod/(Merge)_phenome_(1)"
DEFAULT_SAVE = Path.home() / "Documents/Paradox Interactive/Stellaris/save games/2_1832484322/phenomex303.sav"
DEFAULT_GAME = Path(r"E:\SteamLibrary\steamapps\common\Stellaris")

# Резервный словарь русских названий для Солнечной системы (если ключ не найден в yml)
FALLBACK_NAMES_RU = {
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

# Маппинг конкретных объектов / классов планет к наиболее выразительным текстурам
SPECIAL_BODY_TEXTURES = {
    "NAME_Mercury": ("game", "gfx/models/planets/barren_02_diffuse.dds"),
    "NAME_Venus": ("game", "gfx/models/planets/toxic_01_venus_diffuse.dds"),
    "NAME_Earth": ("game", "gfx/models/planets/continental_01_diffuse.dds"),
    "NAME_Luna": ("game", "gfx/models/planets/cold_barren_02_diffuse.dds"),
    "NAME_Mars": ("game", "gfx/models/planets/arid_01_diffuse.dds"),
    "NAME_Jupiter": ("game", "gfx/models/planets/gas_giant_01_diffuse.dds"),
    "NAME_Io": ("game", "gfx/models/planets/molten_02_diffuse.dds"),
    "NAME_Europa": ("game", "gfx/models/planets/frozen_01_diffuse.dds"),
    "NAME_Ganymede": ("game", "gfx/models/planets/frozen_02_diffuse.dds"),
    "NAME_Callisto": ("game", "gfx/models/planets/cold_barren_01_diffuse.dds"),
    "NAME_Saturn": ("game", "gfx/models/planets/gas_giant_05_diffuse.dds"),
    "NAME_Titan": ("game", "gfx/models/planets/toxic_01_orange_diffuse.dds"),
    "NAME_Uranus": ("game", "gfx/models/planets/gas_giant_08_diffuse.dds"),
    "NAME_Neptune": ("game", "gfx/models/planets/gas_giant_07_diffuse.dds"),
    "NAME_Triton": ("game", "gfx/models/planets/frozen_03_diffuse.dds"),
}

CLASS_FALLBACK_TEXTURES = {
    "pc_continental": ("game", "gfx/models/planets/continental_02_diffuse.dds"),
    "pc_arid": ("game", "gfx/models/planets/arid_02_diffuse.dds"),
    "pc_molten": ("game", "gfx/models/planets/molten_01_diffuse.dds"),
    "pc_toxic": ("game", "gfx/models/planets/toxic_01_diffuse.dds"),
    "pc_frozen": ("game", "gfx/models/planets/frozen_01_diffuse.dds"),
    "pc_barren": ("game", "gfx/models/planets/barren_01_diffuse.dds"),
    "pc_barren_cold": ("game", "gfx/models/planets/cold_barren_02_diffuse.dds"),
    "pc_gas_giant": ("game", "gfx/models/planets/gas_giant_05_diffuse.dds"),
    "pc_asteroid": ("game", "gfx/models/planets/barren_04_diffuse.dds"),
    "pc_ice_asteroid": ("game", "gfx/models/planets/frozen_03_diffuse.dds"),
    "pc_ocean": ("game", "gfx/models/planets/ocean_01_diffuse.dds"),
    "pc_gaia": ("game", "gfx/models/planets/gaia_01_diffuse.dds"),
    "pc_alpine": ("game", "gfx/models/planets/alpine_01_diffuse.dds"),
    "pc_city": ("game", "gfx/models/planets/city_planet_01_diffuse.dds"),
}

# Настройка облаков (слой, прозрачность, скорость вращения)
CLOUD_PRESETS = {
    "pc_continental": ("medium", 0.72, 0.045),
    "pc_ocean": ("medium", 0.78, 0.050),
    "pc_gaia": ("thin", 0.55, 0.040),
    "pc_alpine": ("thin", 0.50, 0.038),
    "pc_arid": ("thin", 0.22, 0.030),
    "pc_toxic": ("heavy", 0.85, 0.065),
}

ATMOSPHERE_PRESETS = {
    "NAME_Earth": {"color": "#5ca8ff", "intensity": 0.75},
    "NAME_Venus": {"color": "#ebd07a", "intensity": 0.65},
    "NAME_Mars": {"color": "#e08352", "intensity": 0.38},
    "NAME_Jupiter": {"color": "#d9b78c", "intensity": 0.35},
    "NAME_Saturn": {"color": "#dfd0a4", "intensity": 0.35},
    "NAME_Uranus": {"color": "#7ed6e6", "intensity": 0.55},
    "NAME_Neptune": {"color": "#4d84ff", "intensity": 0.60},
}

CLASS_ATMOSPHERE_FALLBACK = {
    "pc_continental": {"color": "#5ca8ff", "intensity": 0.70},
    "pc_ocean": {"color": "#4da6ff", "intensity": 0.75},
    "pc_gaia": {"color": "#6fd1ff", "intensity": 0.72},
    "pc_toxic": {"color": "#c9c065", "intensity": 0.60},
    "pc_arid": {"color": "#e09968", "intensity": 0.35},
    "pc_gas_giant": {"color": "#a8c2e0", "intensity": 0.38},
}

STAR_CLASS_HEX = {
    "pc_g_star": ["#fff8dc", "#ffc145", "#d95b16"],
    "pc_g_giant_star": ["#fff8dc", "#ffc145", "#d95b16"],
    "pc_a_star": ["#ffffff", "#a8d4ff", "#4f88d6"],
    "pc_b_star": ["#f2f7ff", "#87bfff", "#396ac2"],
    "pc_f_star": ["#ffffff", "#fff0c9", "#d4b47a"],
    "pc_k_star": ["#ffe0b2", "#ff8d36", "#a8360b"],
    "pc_m_star": ["#ffb085", "#e84a27", "#7d1709"],
    "pc_black_hole": ["#141020", "#5b3299", "#05040a"],
}

SYSTEM_ALIASES = {
    "солнце": ("sol", ["Солнце", "NAME_Sol"]),
}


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


def pick_skybox_dds(mod_dir: Path, game_dir: Path, star_class: str, dist_pct: float, in_nebula: bool) -> str:
    """Подбирает относительный путь текстуры скайбокса из worldgfx."""
    wg_map = {
        "sc_g": "star_g_class.txt",
        "sc_g_giant": "star_g_class.txt",
        "sc_a": "star_a_class.txt",
        "sc_b": "star_b_class.txt",
        "sc_f": "star_f_class.txt",
        "sc_k": "star_k_class.txt",
        "sc_m": "star_m_class.txt",
        "sc_black_hole": "star_black_hole.txt",
    }
    fname = wg_map.get(star_class, "star_g_class.txt")
    wg_file = mod_dir / "gfx/worldgfx" / fname
    if not wg_file.exists():
        wg_file = game_dir / "gfx/worldgfx" / fname
    if wg_file.exists():
        txt = wg_file.read_text(encoding="utf-8", errors="replace")
        for line in txt.splitlines():
            line = line.split("#", 1)[0].strip()
            if not line.startswith("galaxy_background"):
                continue
            m_tex = re.search(r'texture\s*=\s*"([^"]+)"', line)
            if not m_tex:
                continue
            if "has_star_flag" in line:
                continue
            if "is_inside_nebula = yes" in line and not in_nebula:
                continue
            m_dist = re.search(r"distance_to_core_percent\s*<\s*([\d.]+)", line)
            if m_dist:
                if dist_pct < float(m_dist.group(1)):
                    return m_tex.group(1)
            elif "always = yes" in line or "trigger" not in line or ("is_inside_nebula = yes" in line and in_nebula):
                return m_tex.group(1)
    return "gfx/map/5_yellow.dds"


def hsv_to_hex(h: float, s: float, v: float) -> str:
    r, g, b = colorsys.hsv_to_rgb(h, s, v)
    return f"#{int(r * 255):02x}{int(g * 255):02x}{int(b * 255):02x}"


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


def convert_dds_webp(src: Path, dst: Path, max_w: int, max_h: int, rgba: bool = False, quality: int = 88, check_equirect: bool = True, rebuild: bool = False) -> str:
    dst.parent.mkdir(parents=True, exist_ok=True)
    if rebuild or not dst.exists():
        im = Image.open(src).convert("RGBA" if rgba else "RGB")
        if check_equirect and abs((im.width / max(1, im.height)) - 2.0) > 0.1:
            print(f"[WARN] Не-equirectangular текстура {src.name}: {im.size}")
        if im.width > max_w or im.height > max_h:
            im = im.resize((max_w, max_h), Image.Resampling.LANCZOS)
        im.save(dst, "WEBP", quality=quality, method=4)
    return str(dst.relative_to(ROOT / "sys3d")).replace("\\", "/")


def export_ring_texture(game_dir: Path, dst: Path) -> str:
    dst.parent.mkdir(parents=True, exist_ok=True)
    if not dst.exists():
        src = game_dir / "gfx/models/planets/ring_tiling_diffuse.dds"
        im = Image.open(src).convert("RGBA")
        # Увеличиваем читаемость альфы для WebGL (в оригинале максимум 95/255)
        r, g, b, a = im.split()
        a = a.point(lambda v: min(255, int(v * 2.1)))
        im = Image.merge("RGBA", (r, g, b, a))
        im.save(dst, "WEBP", quality=90, method=4)
    return str(dst.relative_to(ROOT / "sys3d")).replace("\\", "/")


def resolve_planet_dds(mod_dir: Path, game_dir: Path, raw_name: str, planet_class: str) -> tuple[Path, str]:
    pair = SPECIAL_BODY_TEXTURES.get(raw_name) or CLASS_FALLBACK_TEXTURES.get(planet_class)
    if pair:
        origin, rel = pair
        base = mod_dir if origin == "mod" else game_dir
        cand = base / rel
        if cand.exists():
            slug = cand.stem.replace("_diffuse", "").lower()
            return cand, slug
    # Резерв: barren_01
    cand = game_dir / "gfx/models/planets/barren_01_diffuse.dds"
    return cand, "barren_01"


def build_system(slug_ru: str, save_path: Path, mod_dir: Path, game_dir: Path, rebuild: bool = False) -> Path:
    out_slug, name_candidates = SYSTEM_ALIASES.get(slug_ru.lower(), (slug_ru.lower(), [slug_ru]))
    sys3d_dir = ROOT / "sys3d"
    assets_dir = sys3d_dir / "assets"

    with zipfile.ZipFile(save_path) as zf:
        gs = zf.read("gamestate").decode("utf-8", errors="replace")

    go_text = extract_block(gs, r"^galactic_object=\s*\{")
    sys_blocks = re.findall(r"(?m)^\t(\d+)=\n\t\{\n(.*?)\n\t\}", go_text, re.S)

    target_sid, target_body, sys_name = None, None, None
    for sid, body in sys_blocks:
        m_key = re.search(r'name=\s*\{[^}]*key="([^"]+)"', body, re.S)
        if not m_key:
            continue
        k = m_key.group(1)
        if k in name_candidates or k.lower() in [c.lower() for c in name_candidates]:
            target_sid, target_body, sys_name = sid, body, k
            break

    if not target_body:
        raise RuntimeError(f"Система {slug_ru} не найдена в {save_path}")

    m_coord = re.search(r"coordinate=\s*\{\s*x=([-\d.]+)\s+y=([-\d.]+)", target_body, re.S)
    gx, gy = float(m_coord.group(1)), float(m_coord.group(2))
    dist_pct = min(1.0, math.hypot(gx, gy) / 500.0)
    star_cls_m = re.search(r'star_class="([^"]+)"', target_body)
    star_class = star_cls_m.group(1) if star_cls_m else "pc_g_star"
    in_nebula = "nebula=" in target_body
    pids = re.findall(r"\t\tplanet=(\d+)", target_body)

    # Скайбокс
    sky_rel = pick_skybox_dds(mod_dir, game_dir, star_class, dist_pct, in_nebula)
    sky_src = mod_dir / sky_rel
    if not sky_src.exists():
        sky_src = game_dir / sky_rel
    sky_name = sky_src.stem.lower()
    sky_faces = export_cubemap_webp(sky_src, assets_dir / "skybox" / sky_name, size=2048, quality=82, rebuild=rebuild)

    # Текстуры и цвета звезды из Stellaris (star_g_class.txt + PixelPdxMeshStar)
    def pick_worldgfx(rel_path: str) -> Path:
        p = mod_dir / rel_path
        return p if p.exists() else game_dir / rel_path

    lava_noise_src = pick_worldgfx("gfx/worldgfx/lava_noise.dds")
    lava_d_src = pick_worldgfx("gfx/worldgfx/lava_d.dds")
    stone_d_src = pick_worldgfx("gfx/worldgfx/stone_d.dds")

    star_material = {
        "lavaNoise": export_cubemap_webp(lava_noise_src, assets_dir / "star/lava_noise", size=256, quality=85, rebuild=rebuild),
        "lavaDiffuse": convert_dds_webp(lava_d_src, assets_dir / "star/lava_d.webp", 512, 512, rgba=False, quality=86, check_equirect=False, rebuild=rebuild),
        "stoneDiffuse": convert_dds_webp(stone_d_src, assets_dir / "star/stone_d.webp", 512, 512, rgba=False, quality=86, check_equirect=False, rebuild=rebuild),
        "brightColor": "#ffdf85",
        "hotStoneColor": hsv_to_hex(0.15, 0.70, 1.00),
        "coldStoneColor": hsv_to_hex(0.09, 0.85, 0.90),
    }

    # 3 общие текстуры облаков из модпака
    cloud_sources = {
        "thin": mod_dir / "gfx/models/planets/thin_clouds/wp_nw_clouds_thin_01_4k_diffuse.dds",
        "medium": mod_dir / "gfx/models/planets/medium_clouds/wp_nw_clouds_medium_01_4k_diffuse.dds",
        "heavy": mod_dir / "gfx/models/planets/heavy_clouds/wp_nw_clouds_heavy_01_diffuse.dds",
    }
    cloud_paths = {}
    for cname, csrc in cloud_sources.items():
        if csrc.exists():
            cloud_paths[cname] = convert_dds_webp(
                csrc, assets_dir / "clouds" / f"{cname}.webp", 1024, 512, rgba=True, quality=82, check_equirect=True, rebuild=rebuild
            )

    ring_rel = export_ring_texture(game_dir, assets_dir / "rings/gas_giant_ring.webp")

    # Парсим планеты системы
    pl_text = extract_block(gs, r"^planets=\s*\{\s*\n\tplanet=\s*\{")
    raw_bodies = []
    name_keys = set()
    for pid in pids:
        m = re.search(rf"(?m)^\t\t{pid}=\n\t\t\{{\n(.*?)\n\t\t\}}", pl_text, re.S)
        if not m:
            continue
        pb = m.group(1)
        nm_m = re.search(r'name=\s*\{[^}]*key="([^"]+)"', pb, re.S)
        raw_name = nm_m.group(1) if nm_m else f"Body {pid}"
        if raw_name.startswith("NAME_"):
            name_keys.add(raw_name)
        pc_m = re.search(r'planet_class="([^"]+)"', pb)
        pclass = pc_m.group(1) if pc_m else "pc_barren"
        co_m = re.search(r"coordinate=\s*\{\s*x=([-\d.]+)\s+y=([-\d.]+)", pb, re.S)
        sx, sy = (float(co_m.group(1)), float(co_m.group(2))) if co_m else (0.0, 0.0)
        sz_m = re.search(r"planet_size=(\d+)", pb)
        orb_m = re.search(r"orbit=([\d.]+)", pb)
        moon_of_m = re.search(r"moon_of=(\d+)", pb)
        raw_bodies.append({
            "id": int(pid),
            "rawName": raw_name,
            "planetClass": pclass,
            "x": round(-sx, 5),
            "y": round(sy, 5),
            "size": int(sz_m.group(1)) if sz_m else 10,
            "orbit": float(orb_m.group(1)) if orb_m else 0.0,
            "isStar": pclass.endswith("_star") or pclass == "pc_black_hole",
            "isMoon": "is_moon=yes" in pb,
            "moonOf": int(moon_of_m.group(1)) if moon_of_m else None,
            "hasRing": "has_ring=yes" in pb,
        })

    ru_loc = load_ru_localisation(game_dir, mod_dir, name_keys)

    bodies = []
    asteroid_orbits = set()
    for b in raw_bodies:
        rn = b["rawName"]
        display_name = ru_loc.get(rn) or FALLBACK_NAMES_RU.get(rn) or rn.replace("NAME_", "").replace("_", " ")
        if b["isStar"]:
            tex_rel = None
            normal_rel = None
            star_colors = STAR_CLASS_HEX.get(b["planetClass"], STAR_CLASS_HEX["pc_g_star"])
        else:
            star_colors = None
            dds_src, tex_slug = resolve_planet_dds(mod_dir, game_dir, rn, b["planetClass"])
            max_w, max_h = (512, 256) if (b["isMoon"] or "asteroid" in b["planetClass"]) else (1024, 512)
            tex_rel = convert_dds_webp(
                dds_src, assets_dir / "planets" / f"{tex_slug}_{max_w}.webp", max_w, max_h, rgba=False, quality=88, check_equirect=True, rebuild=rebuild
            )
            normal_src = dds_src.with_name(dds_src.name.replace("_diffuse.dds", "_normal.dds"))
            normal_rel = None
            if normal_src.exists():
                normal_rel = convert_dds_webp(
                    normal_src, assets_dir / "planets" / f"{tex_slug}_normal_512.webp", 512, 256, rgba=False, quality=85, check_equirect=True, rebuild=rebuild
                )

        atmosphere = None
        if not b["isStar"] and not b["isMoon"]:
            atmosphere = ATMOSPHERE_PRESETS.get(rn) or CLASS_ATMOSPHERE_FALLBACK.get(b["planetClass"])

        clouds = None
        if not b["isStar"] and not b["isMoon"] and b["planetClass"] in CLOUD_PRESETS:
            ckey, cop, cspd = CLOUD_PRESETS[b["planetClass"]]
            if ckey in cloud_paths:
                clouds = {"map": cloud_paths[ckey], "opacity": cop, "speed": cspd}

        if "asteroid" in b["planetClass"] and b["orbit"] > 0:
            asteroid_orbits.add(round(b["orbit"], 2))

        bodies.append({
            "id": b["id"],
            "name": display_name,
            "rawName": rn,
            "planetClass": b["planetClass"],
            "size": b["size"],
            "orbit": b["orbit"],
            "x": b["x"],
            "y": b["y"],
            "isStar": b["isStar"],
            "isMoon": b["isMoon"],
            "moonOf": b["moonOf"],
            "hasRing": b["hasRing"],
            "texture": tex_rel,
            "normalMap": normal_rel,
            "starColors": star_colors,
            "clouds": clouds,
            "atmosphere": atmosphere,
            "ringTexture": ring_rel if b["hasRing"] else None,
        })

    belts = [{"radius": r, "width": 18} for r in sorted(asteroid_orbits)]

    out_data = {
        "systemId": int(target_sid),
        "slug": out_slug,
        "name": sys_name,
        "starClass": star_class,
        "galaxyCoord": [gx, gy],
        "distanceToCorePercent": round(dist_pct, 4),
        "skybox": sky_faces,
        "starMaterial": star_material,
        "belts": belts,
        "bodies": bodies,
    }

    data_path = sys3d_dir / "data" / f"{out_slug}.json"
    data_path.parent.mkdir(parents=True, exist_ok=True)
    data_path.write_text(json.dumps(out_data, ensure_ascii=False, indent=2), encoding="utf-8")
    return data_path


def main():
    ap = argparse.ArgumentParser(description="Сборка 3D-данных и WebP-текстур системы из сейва Stellaris")
    ap.add_argument("--system", default="солнце", help="Название или слаг системы (по умолчанию солнце)")
    ap.add_argument("--save", type=Path, default=DEFAULT_SAVE)
    ap.add_argument("--mod", type=Path, default=DEFAULT_MOD)
    ap.add_argument("--game", type=Path, default=DEFAULT_GAME)
    ap.add_argument("--rebuild", action="store_true", help="Пересобрать существующие WebP-ассеты")
    args = ap.parse_args()

    out = build_system(args.system, args.save, args.mod, args.game, rebuild=args.rebuild)
    print(f"Built 3D system JSON: {out}")


if __name__ == "__main__":
    main()
