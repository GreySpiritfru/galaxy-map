#!/usr/bin/env python3
"""
Офлайн-конвертер 3D-кораблей и мегаструктур Stellaris (.mesh + .dds)
в компактные бинарные меши (.bin) и WebP-текстуры для sys3d.

Запускается независимо от tools/build_system_3d.py и пишет:
  - sys3d/assets/ships/<id>.bin
  - sys3d/assets/ships/tex/<name>.webp
  - sys3d/data/ships.json
"""

import argparse
import json
import math
import struct
import sys
from pathlib import Path

try:
    import numpy as np
    from PIL import Image
except ImportError as exc:
    sys.exit(f"Нужны Pillow и numpy: {exc}")

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "sys3d" / "assets" / "ships"
TEX_DIR = OUT_DIR / "tex"
DATA_OUT = ROOT / "sys3d" / "data" / "ships.json"
SOL_JSON = ROOT / "sys3d" / "data" / "sol.json"

WORKSHOP_ROOT = Path(r"E:\SteamLibrary\steamapps\workshop\content\281990")
MERGE_SHIPS = Path.home() / "Documents/Paradox Interactive/Stellaris/mod/(Merge)_phenome_(1)/gfx/models/ships"
VANILLA_SHIPS = Path(r"E:\SteamLibrary\steamapps\common\Stellaris\gfx\models\ships")


def build_ship_catalog() -> list[dict]:
    """Возвращает 4 тестовые модели для Этапа 2 и их позиции относительно Земли/Солнца."""
    earth_x, earth_y = -9.35, 59.40
    if SOL_JSON.exists():
        sol = json.loads(SOL_JSON.read_text(encoding="utf-8"))
        for b in sol.get("bodies", []):
            if str(b.get("id")) == "3" or b.get("name") == "Земля":
                earth_x = float(b["x"])
                earth_y = float(b["y"])
                break

    return [
        {
            "id": "ship_phenom",
            "name": "Феном",
            "role": "Джаггернаут · прототип корабля-города",
            "sourceMod": "Kurogane 2.0 (fe_01_juggernaut)",
            "meshPath": WORKSHOP_ROOT / "3245080043/gfx/models/ships/fe_01/juggernaut/fe_01_juggernaut.mesh",
            "pos": [round(earth_x + 7.5, 2), 1.2, round(earth_y + 5.5, 2)],
            "rotY": 2.35,
            "length": 5.2,
            "spinY": 0.0,
            "bobAmp": 0.04,
            "fallbackColor": "#5c708a",
            "empireColor": "#4da8ff",
            "emissiveColor": "#78d4ff",
            "emissiveBoost": 2.9,
            "note": "Тестовый флагман из модпака; переход в SVG-схему внутрянки будет подключён на следующем шаге.",
        },
        {
            "id": "ship_cruiser",
            "name": "Крейсер «Хиигара»",
            "role": "Боевой крейсер сопровождения",
            "sourceMod": "Hiigara Shipset (hw_01_battleship)",
            "meshPath": WORKSHOP_ROOT / "1944445511/gfx/models/ships/hw_01/hw_01_battleship.mesh",
            "pos": [round(earth_x - 5.5, 2), -0.6, round(earth_y + 6.5, 2)],
            "rotY": 1.9,
            "length": 2.8,
            "spinY": 0.0,
            "bobAmp": 0.03,
            "fallbackColor": "#7f8f9e",
            "empireColor": "#66b8ff",
            "emissiveColor": "#8ce0ff",
            "emissiveBoost": 2.1,
            "note": "Лёгкий многокомпонентный крейсер для проверки масштаба и пиксельного режима.",
        },
        {
            "id": "ship_station",
            "name": "Станция «Цитадель»",
            "role": "Орбитальная станция класса Цитадель",
            "sourceMod": "Earth Force Shipset (earth_force_citadel)",
            "meshPath": WORKSHOP_ROOT / "2926749424/gfx/models/ships/earth_force/starbase/earth_force_citadel.mesh",
            "pos": [round(earth_x + 14.5, 2), 1.4, round(earth_y - 10.5, 2)],
            "rotY": 0.6,
            "length": 4.4,
            "spinY": 0.06,
            "bobAmp": 0.0,
            "fallbackColor": "#8d96a3",
            "empireColor": "#d6a05c",
            "emissiveColor": "#ffbe6b",
            "emissiveBoost": 2.0,
            "note": "Многосекционная станция на орбите сектора Земли с медленным вращением.",
        },
        {
            "id": "ship_mega",
            "name": "Декомпрессор материи",
            "role": "Гигаструктура добычи звёздного вещества",
            "sourceMod": "Gigastructural Engineering (matter_decompressor_stage_4)",
            "meshPath": WORKSHOP_ROOT / "1121692237/gfx/models/ships/megastructures/quasistellar/giga_machine_01_matter_decompressor_stage_4.mesh",
            "pos": [-46.0, 0.0, 34.0],
            "rotY": -0.7,
            "length": 22.0,
            "spinY": 0.025,
            "bobAmp": 0.0,
            "fallbackColor": "#6b6166",
            "empireColor": "#ff7a45",
            "emissiveColor": "#ff9b42",
            "emissiveBoost": 2.5,
            "note": "Крупная орбитальная мегаструктура для проверки больших габаритов в системе.",
        },
    ]


def parse_pdxmesh(path: Path) -> dict:
    """Разбирает бинарный Paradox .mesh (формат @@b@) в дерево узлов."""
    data = path.read_bytes()
    if data[:4] != b"@@b@":
        raise RuntimeError(f"{path.name}: неизвестная сигнатура {data[:4]!r}")
    pos = 4
    n = len(data)

    def read_str() -> str:
        nonlocal pos
        slen = struct.unpack_from("<I", data, pos)[0]
        pos += 4
        s = data[pos: pos + slen].decode("utf-8", errors="replace")
        pos += slen
        return s.rstrip("\x00")

    root = {"_name": "root", "_children": [], "_props": {}}
    stack = [(0, root)]
    while pos < n:
        ch = data[pos: pos + 1]
        if ch == b"[":
            depth = 0
            while pos < n and data[pos: pos + 1] == b"[":
                depth += 1
                pos += 1
            end = data.index(b"\x00", pos)
            name = data[pos:end].decode("utf-8", errors="replace")
            pos = end + 1
            while len(stack) > 1 and stack[-1][0] >= depth:
                stack.pop()
            node = {"_name": name, "_children": [], "_props": {}}
            stack[-1][1]["_children"].append(node)
            stack.append((depth, node))
        elif ch == b"!":
            pos += 1
            namelen = data[pos]
            pos += 1
            pname = data[pos: pos + namelen].decode("utf-8", errors="replace")
            pos += namelen
            ptype = data[pos: pos + 1]
            pos += 1
            count = struct.unpack_from("<I", data, pos)[0]
            pos += 4
            if ptype == b"i":
                val = struct.unpack_from(f"<{count}i", data, pos)
                pos += 4 * count
            elif ptype == b"f":
                val = struct.unpack_from(f"<{count}f", data, pos)
                pos += 4 * count
            elif ptype == b"s":
                val = [read_str() for _ in range(count)]
            else:
                raise RuntimeError(f"{path.name}: неизвестный тип свойства {ptype!r} ({pname})")
            stack[-1][1]["_props"][pname] = val
        else:
            raise RuntimeError(f"{path.name}: неожиданный маркер {ch!r} на позиции {pos}")
    return root


def collect_submeshes(root: dict) -> list[dict]:
    """Извлекает все сабмеши с геометрией и материалом из дерева Paradox .mesh."""
    out = []

    def walk(node: dict, parent_name: str = "") -> None:
        name = node.get("_name", "")
        if name == "mesh":
            props = node["_props"]
            if "p" in props and "tri" in props:
                mat_props = {}
                for c in node["_children"]:
                    if c.get("_name") == "material":
                        mat_props = c["_props"]
                        break
                out.append({
                    "name": parent_name or f"part_{len(out)}",
                    "p": props["p"],
                    "n": props.get("n"),
                    "ta": props.get("ta"),
                    "u0": props.get("u0"),
                    "tri": props["tri"],
                    "mat": {
                        "shader": (mat_props.get("shader") or [""])[0],
                        "diff": (mat_props.get("diff") or [""])[0],
                        "n": (mat_props.get("n") or [""])[0],
                        "spec": (mat_props.get("spec") or [""])[0],
                    },
                })
        for c in node["_children"]:
            walk(c, name if name not in ("root", "object", "mesh") else parent_name)

    walk(root)
    return out


def compute_tangents(pos: np.ndarray, norm: np.ndarray, uv: np.ndarray, idx: np.ndarray) -> np.ndarray:
    """Вычисляет тангенты (V, 4) при отсутствии или неполноте данных в .mesh."""
    vcount = len(pos)
    tan1 = np.zeros((vcount, 3), dtype=np.float32)
    tan2 = np.zeros((vcount, 3), dtype=np.float32)
    tris = idx.reshape(-1, 3)
    for i0, i1, i2 in tris:
        p0, p1, p2 = pos[i0], pos[i1], pos[i2]
        w0, w1, w2 = uv[i0], uv[i1], uv[i2]
        e1 = p1 - p0
        e2 = p2 - p0
        du1, dv1 = w1[0] - w0[0], w1[1] - w0[1]
        du2, dv2 = w2[0] - w0[0], w2[1] - w0[1]
        det = du1 * dv2 - du2 * dv1
        r = 1.0 / det if abs(det) > 1e-8 else 0.0
        sdir = (e1 * dv2 - e2 * dv1) * r
        tdir = (e2 * du1 - e1 * du2) * r
        tan1[i0] += sdir
        tan1[i1] += sdir
        tan1[i2] += sdir
        tan2[i0] += tdir
        tan2[i1] += tdir
        tan2[i2] += tdir

    out = np.zeros((vcount, 4), dtype=np.float32)
    for i in range(vcount):
        n = norm[i]
        t = tan1[i]
        t = t - n * np.dot(n, t)
        ln = np.linalg.norm(t)
        if ln > 1e-6:
            t /= ln
        else:
            ref = np.array([1.0, 0.0, 0.0], dtype=np.float32) if abs(n[1]) > 0.9 else np.array([0.0, 1.0, 0.0], dtype=np.float32)
            t = np.cross(ref, n)
            t /= max(1e-6, float(np.linalg.norm(t)))
        w = -1.0 if np.dot(np.cross(n, t), tan2[i]) < 0.0 else 1.0
        out[i, :3] = t
        out[i, 3] = w
    return out


def find_texture(filename: str, mesh_path: Path, tex_index: dict[str, Path]) -> Path | None:
    """Ищет текстуру сначала рядом с .mesh, затем внутри его мода, затем в мердже и ванилле."""
    if not filename:
        return None
    direct = mesh_path.parent / filename
    if direct.exists():
        return direct
    for anc in mesh_path.parents:
        if anc.name == "ships":
            hits = list(anc.rglob(filename))
            if hits:
                return hits[0]
            break
    key = filename.lower()
    if key in tex_index:
        return tex_index[key]
    return None


def build_tex_index() -> dict[str, Path]:
    """Индексирует .dds в мердже и ванильной папке ships для запасного поиска."""
    index: dict[str, Path] = {}
    for root in (VANILLA_SHIPS, MERGE_SHIPS):
        if not root.exists():
            continue
        for p in root.rglob("*.dds"):
            index[p.name.lower()] = p
    return index


def export_ship_texture(src: Path, kind: str, rebuild: bool, cache: dict[tuple[str, str], str]) -> str:
    """Конвертирует DDS корабля (diffuse/normal/specular) в WebP и возвращает путь относительно sys3d."""
    ck = (str(src.resolve()), kind)
    if ck in cache:
        return cache[ck]

    TEX_DIR.mkdir(parents=True, exist_ok=True)
    stem = src.stem.lower().replace(" ", "_")
    dst = TEX_DIR / f"{stem}__{kind}.webp"
    rel = str(dst.relative_to(ROOT / "sys3d")).replace("\\", "/")

    if not rebuild and dst.exists():
        cache[ck] = rel
        return rel

    im = Image.open(src).convert("RGBA")
    max_dim = 1024
    if kind == "diffuse":
        if max(im.width, im.height) > max_dim:
            scale = max_dim / max(im.width, im.height)
            im = im.resize((max(1, int(round(im.width * scale))), max(1, int(round(im.height * scale)))), Image.Resampling.LANCZOS)
        im.save(dst, "WEBP", quality=80, method=4)
    elif kind == "normal":
        arr = np.asarray(im, dtype=np.uint8)
        g_ch = arr[:, :, 1]
        b_ch = arr[:, :, 2]
        a_ch = arr[:, :, 3]
        a_min, a_max = int(a_ch.min()), int(a_ch.max())
        a_mean = float(a_ch.mean())
        is_dxt5nm = (a_mean < 220.0) and ((a_max - a_min) > 12)
        if is_dxt5nm:
            # В PdxMeshShip B-канал нормальки несёт маску самосвечения окон/дюз.
            # Сохраняем nx=G, ny=255-A и маску emissive=B в RGB без альфы.
            out_arr = np.stack([g_ch, 255 - a_ch, b_ch], axis=-1)
        else:
            out_arr = arr[:, :, :3]
        out_im = Image.fromarray(out_arr, mode="RGB")
        if max(out_im.width, out_im.height) > max_dim:
            scale = max_dim / max(out_im.width, out_im.height)
            out_im = out_im.resize((max(1, int(round(out_im.width * scale))), max(1, int(round(out_im.height * scale)))), Image.Resampling.LANCZOS)
        out_im.save(dst, "WEBP", quality=84, method=4)
    else:
        if max(im.width, im.height) > max_dim:
            scale = max_dim / max(im.width, im.height)
            im = im.resize((max(1, int(round(im.width * scale))), max(1, int(round(im.height * scale)))), Image.Resampling.LANCZOS)
        im.save(dst, "WEBP", quality=76, method=4)

    cache[ck] = rel
    return rel


def convert_ship(spec: dict, tex_index: dict[str, Path], tex_cache: dict, rebuild: bool) -> dict:
    """Конвертирует один .mesh и его текстуры в .bin + запись для ships.json."""
    mesh_path: Path = spec["meshPath"]
    if not mesh_path.exists():
        raise FileNotFoundError(f"Не найден .mesh: {mesh_path}")

    root = parse_pdxmesh(mesh_path)
    raw_subs = collect_submeshes(root)
    if not raw_subs:
        raise RuntimeError(f"В {mesh_path.name} не найдено ни одного сабмеша")

    # Единый bounding box по всей модели для центрирования и нормировки maxExtent = 1.0
    all_mins = []
    all_maxs = []
    parsed_subs = []
    for sub in raw_subs:
        p = np.array(sub["p"], dtype=np.float32).reshape(-1, 3)
        vcount = len(p)
        n = np.array(sub["n"], dtype=np.float32).reshape(-1, 3) if sub["n"] else np.tile([0.0, 1.0, 0.0], (vcount, 1)).astype(np.float32)
        if sub["u0"] and len(sub["u0"]) == vcount * 2:
            uv = np.array(sub["u0"], dtype=np.float32).reshape(-1, 2)
        else:
            uv = np.zeros((vcount, 2), dtype=np.float32)
        # В DDS V=0 сверху, в WebP Three.js (flipY=true) V=1 сверху — переворачиваем V.
        uv[:, 1] = 1.0 - uv[:, 1]

        idx = np.array(sub["tri"], dtype=np.uint32)
        if sub["ta"] and len(sub["ta"]) == vcount * 4:
            ta = np.array(sub["ta"], dtype=np.float32).reshape(-1, 4)
        elif sub["ta"] and len(sub["ta"]) == vcount * 3:
            ta3 = np.array(sub["ta"], dtype=np.float32).reshape(-1, 3)
            ta = np.concatenate([ta3, np.ones((vcount, 1), dtype=np.float32)], axis=1)
        else:
            ta = compute_tangents(p, n, uv, idx)

        all_mins.append(p.min(axis=0))
        all_maxs.append(p.max(axis=0))
        parsed_subs.append({
            "name": sub["name"],
            "p": p,
            "n": n,
            "ta": ta,
            "uv": uv,
            "idx": idx,
            "mat": sub["mat"],
        })

    bb_min = np.min(np.vstack(all_mins), axis=0)
    bb_max = np.max(np.vstack(all_maxs), axis=0)
    center = (bb_min + bb_max) * 0.5
    extent = float(np.max(bb_max - bb_min)) or 1.0
    inv_scale = 1.0 / extent

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    bin_path = OUT_DIR / f"{spec['id']}.bin"
    buf = bytearray()
    sub_records = []
    total_tris = 0

    for sub in parsed_subs:
        p = ((sub["p"] - center) * inv_scale).astype("<f4")
        n = sub["n"].astype("<f4")
        ta = sub["ta"].astype("<f4")
        uv = sub["uv"].astype("<f4")
        use_u16 = len(p) <= 65535
        idx = sub["idx"].astype("<u2" if use_u16 else "<u4")
        total_tris += len(idx) // 3

        def append_chunk(arr: np.ndarray) -> tuple[int, int]:
            while len(buf) % 4:
                buf.append(0)
            off = len(buf)
            raw = arr.tobytes()
            buf.extend(raw)
            return off, len(raw)

        p_off, _ = append_chunk(p)
        n_off, _ = append_chunk(n)
        ta_off, _ = append_chunk(ta)
        uv_off, _ = append_chunk(uv)
        i_off, _ = append_chunk(idx)

        mat_out = {"shader": sub["mat"]["shader"] or "PdxMeshShip"}
        for key, kind in (("diff", "diffuse"), ("n", "normal"), ("spec", "specular")):
            fname = sub["mat"].get(key, "")
            if not fname:
                mat_out[kind] = None
                continue
            found = find_texture(fname, mesh_path, tex_index)
            if not found:
                raise FileNotFoundError(f"Не найдена текстура {fname} для {spec['id']} ({sub['name']})")
            mat_out[kind] = export_ship_texture(found, kind, rebuild, tex_cache)

        sub_records.append({
            "name": sub["name"],
            "vertexCount": int(len(p)),
            "indexCount": int(len(idx)),
            "indexType": "u16" if use_u16 else "u32",
            "posOffset": p_off,
            "normOffset": n_off,
            "tangOffset": ta_off,
            "uvOffset": uv_off,
            "idxOffset": i_off,
            "material": mat_out,
        })

    bin_path.write_bytes(bytes(buf))
    size_vec = ((bb_max - bb_min) * inv_scale).tolist()
    return {
        "id": spec["id"],
        "name": spec["name"],
        "role": spec["role"],
        "sourceMod": spec["sourceMod"],
        "isShip": True,
        "bin": str(bin_path.relative_to(ROOT / "sys3d")).replace("\\", "/"),
        "pos": spec["pos"],
        "rotY": spec["rotY"],
        "length": spec["length"],
        "spinY": spec["spinY"],
        "bobAmp": spec["bobAmp"],
        "fallbackColor": spec["fallbackColor"],
        "empireColor": spec["empireColor"],
        "emissiveColor": spec["emissiveColor"],
        "emissiveBoost": spec["emissiveBoost"],
        "normSize": [round(float(v), 4) for v in size_vec],
        "triangles": int(total_tris),
        "note": spec["note"],
        "submeshes": sub_records,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Сборка 3D-кораблей для sys3d")
    parser.add_argument("--rebuild", action="store_true", help="Пересобрать все WebP даже если уже есть")
    args = parser.parse_args()

    catalog = build_ship_catalog()
    tex_index = build_tex_index()
    tex_cache: dict[tuple[str, str], str] = {}
    ships_out = []

    for spec in catalog:
        rec = convert_ship(spec, tex_index, tex_cache, args.rebuild)
        ships_out.append(rec)
        print(
            f"[OK] {rec['id']}: {len(rec['submeshes'])} submeshes, "
            f"{rec['triangles']} tris, bin={(ROOT / 'sys3d' / rec['bin']).stat().st_size // 1024} KB"
        )

    DATA_OUT.parent.mkdir(parents=True, exist_ok=True)
    data = json.loads(DATA_OUT.read_text(encoding="utf-8")) if DATA_OUT.exists() else {}
    # Модели Spore собираются отдельно и не входят в каталог Stellaris.
    imported = [s for s in data.get("ships", []) if s.get("sourceMod", "").startswith("Spore")]
    data["ships"] = ships_out + imported
    DATA_OUT.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    total_bytes = sum(p.stat().st_size for p in OUT_DIR.rglob("*") if p.is_file())
    print(f"Готово: {len(ships_out)} моделей -> {DATA_OUT}, всего в sys3d/assets/ships: {total_bytes / (1024 * 1024):.2f} МБ")


if __name__ == "__main__":
    main()
