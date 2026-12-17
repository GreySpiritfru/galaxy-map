#!/usr/bin/env python3
"""
Универсальный конвертер запечённых 3D-кораблей Spore (.package -> .gmdl + .rast)
в бинарный формат sys3d (.bin + WebP + запись в sys3d/data/ships.json).

Spore_Content.package (DBPF) или кэш редактора (DBBF) после выхода из игры.
Для своей модели: --png <файл из НЛО> --id ship_example --name <имя>.

Пример запуска (корабль Гроксов по умолчанию):
  python tools/build_spore_ship.py
"""

import argparse
import io
import json
import os
import re
import struct
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "sys3d" / "assets" / "ships"
TEX_DIR = OUT_DIR / "tex"
SHIPS_JSON = ROOT / "sys3d" / "data" / "ships.json"
SOL_JSON = ROOT / "sys3d" / "data" / "sol.json"

DEFAULT_SPORE_PKG = Path(r"D:\games\steamapps\common\spore\Data\Spore_Content.package")
DEFAULT_INST = 0x06576DBD  # Корабль Гроксов в Spore_Content.package


def refpack_decompress(data: bytes) -> bytes:
    """Распаковывает EA RefPack (0x10FB) из Spore .package."""
    if len(data) < 5 or data[1] != 0xFB:
        return data
    flags = data[0]
    pos = 2
    pos += (8 if (flags & 1) else 4) if (flags & 0x80) else (6 if (flags & 1) else 3)
    out = bytearray()
    n = len(data)
    while pos < n:
        b0 = data[pos]
        pos += 1
        if not (b0 & 0x80):
            b1 = data[pos]
            pos += 1
            plain = b0 & 3
            copy = ((b0 >> 2) & 7) + 3
            off = ((b0 & 0x60) << 3) + b1 + 1
        elif not (b0 & 0x40):
            b1, b2 = data[pos], data[pos + 1]
            pos += 2
            plain = (b1 >> 6) & 3
            copy = (b0 & 0x3F) + 4
            off = ((b1 & 0x3F) << 8) + b2 + 1
        elif not (b0 & 0x20):
            b1, b2, b3 = data[pos], data[pos + 1], data[pos + 2]
            pos += 3
            plain = b0 & 3
            copy = ((b0 & 0x0C) << 6) + b3 + 5
            off = ((b0 & 0x10) << 12) + (b1 << 8) + b2 + 1
        else:
            if b0 >= 0xFC:
                plain = b0 & 3
                if plain:
                    out.extend(data[pos: pos + plain])
                    pos += plain
                break
            plain = ((b0 & 0x1F) + 1) * 4
            out.extend(data[pos: pos + plain])
            pos += plain
            continue
        if plain:
            out.extend(data[pos: pos + plain])
            pos += plain
        for _ in range(copy):
            out.append(out[-off])
    return bytes(out)


def package_entries(pkg_path: Path, inst_id=None, resource=None):
    """DBPF 3 и DBBF 2 с общим нулевым старшим словом Instance ID."""
    with open(pkg_path, "rb") as f:
        hdr = f.read(96)
        kind, version = struct.unpack_from("<4sI", hdr)
        idx_count = struct.unpack_from("<I", hdr, 36)[0]
        if (kind, version) == (b"DBPF", 3):
            idx_off = struct.unpack_from("<I", hdr, 64)[0]
            idx_size = struct.unpack_from("<I", hdr, 44)[0]
            entry = struct.Struct("<7I")
        elif (kind, version) == (b"DBBF", 2):
            idx_off = struct.unpack_from("<Q", hdr, 56)[0]
            idx_size = struct.unpack_from("<Q", hdr, 40)[0]
            entry = struct.Struct("<3IQ3I")
        else:
            raise RuntimeError(f"{pkg_path.name}: неизвестный формат {kind!r} v{version}")
        if idx_size != 8 + idx_count * entry.size:
            raise RuntimeError(f"{pkg_path}: нестандартный индекс DBPF")
        f.seek(idx_off)
        buf = f.read(idx_size)
        if len(buf) != idx_size or struct.unpack_from("<II", buf) != (4, 0):
            raise RuntimeError(f"{pkg_path.name}: неподдерживаемая структура индекса")
        for t, g, i, off, csz, dsz, comp in entry.iter_unpack(memoryview(buf)[8:]):
            if inst_id is not None and i != inst_id:
                continue
            if resource is not None and (t, g) != resource:
                continue
            f.seek(off)
            raw = f.read(csz & 0x7FFFFFFF)
            data = refpack_decompress(raw) if (comp & 0xFFFF) == 0xFFFF else raw
            if len(data) != dsz:
                raise RuntimeError(f"{pkg_path.name}: неполная запись {i:#x}")
            yield t, g, i, data


def read_dbpf_entries(pkg_path: Path, inst_id: int) -> dict[tuple[int, int], bytes]:
    return {(t, g): raw for t, g, _, raw in package_entries(pkg_path, inst_id)}


def decode_rast(raw: bytes) -> Image.Image:
    """Декодирует Spore .rast (DXT1/DXT5 или BGRA A8R8G8B8) в PIL.Image RGBA."""
    ver, w, h, mips, flags = struct.unpack_from("<5I", raw, 0)
    fmt = raw[20:24]
    if fmt in (b"DXT5", b"DXT1"):
        dsz = struct.unpack_from("<I", raw, 24)[0]
        pix = raw[28: 28 + dsz]
        dds_hdr = bytearray(128)
        dds_hdr[:4] = b"DDS "
        struct.pack_into("<IIIIIII", dds_hdr, 4, 124, 0x000A1007, h, w, dsz, 0, mips)
        struct.pack_into("<II4s", dds_hdr, 76, 32, 0x4, fmt)
        struct.pack_into("<II", dds_hdr, 108, 0x401008, 0)
        return Image.open(io.BytesIO(bytes(dds_hdr) + pix)).convert("RGBA")
    if fmt == b"\x15\x00\x00\x00":
        pix = raw[28: 28 + w * h * 4]
        arr = np.frombuffer(pix, dtype=np.uint8).reshape(h, w, 4)[:, :, [2, 1, 0, 3]]
        return Image.fromarray(arr, "RGBA")
    raise RuntimeError(f"Неизвестный формат .rast: {fmt!r}")


def mesh_tangents(p, n, uv, idx):
    """Базис нормалей по итоговой развёртке, включая зеркальные острова."""
    i, j, k = idx.reshape(-1, 3).T
    e1, e2 = p[j] - p[i], p[k] - p[i]
    u1, u2 = uv[j] - uv[i], uv[k] - uv[i]
    det = u1[:, 0] * u2[:, 1] - u1[:, 1] * u2[:, 0]
    inv = np.divide(1., det, out=np.zeros_like(det), where=np.abs(det) > 1e-10)[:, None]
    t, b = np.zeros_like(p), np.zeros_like(p)
    for corner in (i, j, k):
        np.add.at(t, corner, (e1 * u2[:, 1:] - e2 * u1[:, 1:]) * inv)
        np.add.at(b, corner, (e2 * u1[:, :1] - e1 * u2[:, :1]) * inv)
    t -= n * np.sum(n * t, axis=1, keepdims=True)
    bad = np.linalg.norm(t, axis=1) < 1e-7
    t[bad] = np.cross(n[bad], np.eye(3)[np.argmin(np.abs(n[bad]), axis=1)])
    t /= np.maximum(np.linalg.norm(t, axis=1, keepdims=True), 1e-8)
    sign = np.where(np.sum(np.cross(n, t) * b, axis=1) < 0, -1., 1.)
    return np.column_stack((t, sign)).astype(np.float32)


def parse_gmdl(raw: bytes) -> list[dict]:
    """Геометрия Spore .gmdl v8/v9 в координатах Three.js."""
    ver = struct.unpack_from("<I", raw, 0)[0]
    if ver not in (8, 9):
        raise RuntimeError(f"Неподдерживаемая версия .gmdl: {ver}")
    pos = 4
    ext_cnt = struct.unpack_from(">I", raw, pos)[0]
    pos += 4 + ext_cnt * 12
    pos += 4 + 28  # unk + bbox(7f)

    ib_cnt = struct.unpack_from("<I", raw, pos)[0]
    pos += 4
    ibs = []
    for _ in range(ib_cnt):
        prim, cnt, bits, bsz = struct.unpack_from("<4I", raw, pos)
        pos += 16
        dtype = "<u2" if bits == 16 else "<u4"
        ibs.append(np.frombuffer(raw, dtype=dtype, count=cnt, offset=pos).astype(np.uint32))
        pos += bsz

    vf_cnt = struct.unpack_from("<I", raw, pos)[0]
    pos += 4
    vfs = []
    for _ in range(vf_cnt):
        ecnt = struct.unpack_from("<I", raw, pos)[0]
        pos += 4
        # (stream, offset, type, usage, ...)
        elems = {}
        for _ in range(ecnt):
            _, off, etype, usage, _, _ = struct.unpack_from("<6H", raw, pos)
            pos += 12
            elems[usage] = (off, etype)
        vfs.append(elems)

    vb_cnt = struct.unpack_from("<I", raw, pos)[0]
    pos += 4
    subs = []
    for j in range(vb_cnt):
        fmt_idx, vcnt, bsz = struct.unpack_from("<3I", raw, pos)
        pos += 12
        stride = bsz // max(1, vcnt)
        buf = np.frombuffer(raw, dtype=np.uint8, count=bsz, offset=pos).reshape(vcnt, stride)
        pos += bsz

        elems = vfs[fmt_idx]
        p_off = elems[0][0]
        n_off = elems.get(3, (None, None))[0]
        uv_off = elems.get(5, (None, None))[0]

        p_sp = buf[:, p_off: p_off + 12].view("<f4").copy()
        # Поворот осей Spore (Z-up, Y-forward) -> Three.js (Y-up, -Z-forward): (x, y, z) -> (x, z, -y)
        p = np.stack([p_sp[:, 0], p_sp[:, 2], -p_sp[:, 1]], axis=1).astype(np.float32)

        if n_off is not None:
            nb = buf[:, n_off: n_off + 4].astype(np.float32)
            n_sp = nb[:, :3] / 127.5 - 1.0
            n = np.stack([n_sp[:, 0], n_sp[:, 2], -n_sp[:, 1]], axis=1).astype(np.float32)
            n_len = np.linalg.norm(n, axis=1, keepdims=True)
            n = np.divide(n, np.maximum(n_len, 1e-6))
        else:
            n = np.tile([0.0, 1.0, 0.0], (vcnt, 1)).astype(np.float32)

        if uv_off is not None:
            uv = buf[:, uv_off: uv_off + 8].view("<f4").copy()
            # У этого атласа верх соответствует исходному v=-1, Texture.flipY=true.
            uv[:, 1] *= -1.0
        else:
            uv = np.zeros((vcnt, 2), dtype=np.float32)

        idx = ibs[j] if j < len(ibs) else np.arange(vcnt, dtype=np.uint32)
        ta = mesh_tangents(p, n, uv, idx)
        subs.append({"name": f"spore_part_{j}", "p": p, "n": n, "ta": ta, "uv": uv, "idx": idx})

    return subs


def export_spore_textures(blobs: dict[tuple[int, int], bytes], prefix: str) -> dict[str, str | None]:
    """Сохраняет diffuse, normal (с emissive в B) и specular в WebP."""
    TEX_DIR.mkdir(parents=True, exist_ok=True)
    raw_2900 = blobs.get((0x2F4E681C, 0x40652900))
    raw_2901 = blobs.get((0x2F4E681C, 0x40652901))
    raw_2902 = blobs.get((0x2F4E681C, 0x40652902))

    if not raw_2900:
        raise RuntimeError("В .package не найдена diffuse-текстура 0x40652900")

    im_diff = decode_rast(raw_2900)
    a_diff = np.asarray(im_diff, dtype=np.uint8)
    em_ch = a_diff[:, :, 3]  # В Spore alpha diffuse хранит маску свечения иллюминаторов

    # Сохраняем diffuse с alpha=255, чтобы createShipMaterial не накладывал empireColor поверх скина
    diff_out = np.dstack([a_diff[:, :, :3], np.full(a_diff.shape[:2], 255, dtype=np.uint8)])
    diff_path = TEX_DIR / f"{prefix}__diffuse.webp"
    Image.fromarray(diff_out, "RGBA").save(diff_path, "WEBP", quality=86, method=4)

    norm_path = None
    if raw_2902:
        im_norm = decode_rast(raw_2902)
        a_norm = np.asarray(im_norm, dtype=np.uint8)
        # createShipMaterial читает R=nx, G=ny, B=emissiveMask (инверсия Y не требуется или проверена)
        norm_out = np.stack([a_norm[:, :, 0], a_norm[:, :, 1], em_ch], axis=-1)
        norm_path = TEX_DIR / f"{prefix}__normal.webp"
        Image.fromarray(norm_out, "RGB").save(norm_path, "WEBP", quality=88, method=4)

    spec_path = None
    if raw_2901:
        im_mat = decode_rast(raw_2901)
        a_mat = np.asarray(im_mat, dtype=np.uint8)
        # У Spore 2901: R=reflectivity/gloss, G=metal/mask; пакуем в формат createShipMaterial (G=spec, B=metal, A=gloss)
        gloss = np.clip(a_mat[:, :, 0].astype(np.float32) * 0.85 + 32.0, 20, 235).astype(np.uint8)
        metal = np.clip(a_mat[:, :, 1].astype(np.float32) * 0.75 + 65.0, 40, 230).astype(np.uint8)
        spec_g = np.clip(a_mat[:, :, 0].astype(np.float32) * 0.7 + 45.0, 30, 220).astype(np.uint8)
        spec_out = np.stack([np.full_like(gloss, 255), spec_g, metal, gloss], axis=-1)
        spec_path = TEX_DIR / f"{prefix}__specular.webp"
        Image.fromarray(spec_out, "RGBA").save(spec_path, "WEBP", quality=82, method=4)

    rel = lambda p: str(p.relative_to(ROOT / "sys3d")).replace("\\", "/") if p else None
    return {"shader": "PdxMeshShip", "diffuse": rel(diff_path), "normal": rel(norm_path), "specular": rel(spec_path)}


def main() -> None:
    parser = argparse.ArgumentParser(description="Конвертер кораблей Spore (.package -> sys3d)")
    parser.add_argument("--package", type=Path, help="Путь к .package файлу Spore")
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--inst", type=lambda x: int(x, 0), help="Instance ID корабля (hex/int)")
    source.add_argument("--png", type=Path, help="Оригинальный PNG корабля из редактора Spore")
    parser.add_argument("--id", help="ID корабля в ships.json")
    parser.add_argument("--name", help="Отображаемое имя")
    args = parser.parse_args()
    if args.png:
        if not args.id or args.id == "ship_grox":
            parser.error("Для своего корабля задай отдельный --id")
        args.package = args.package or Path(os.environ["APPDATA"]) / "SPORE" / "GraphicsCache.package"
        png = args.png.read_bytes()
        saves = args.package.with_name("EditorSaves.package")
        matches = {i for _, _, i, data in package_entries(saves, resource=(0x2F7D0004, 0x40656200)) if data == png}
        if len(matches) != 1:
            parser.error("Не найден однозначный оригинал PNG в EditorSaves.package")
        args.inst = matches.pop()
        args.name = args.name or args.png.stem
    args.package = args.package or DEFAULT_SPORE_PKG
    if args.inst is None:
        args.inst = DEFAULT_INST
    args.id = args.id or "ship_grox"
    if not re.fullmatch(r"ship_[a-z0-9_]+", args.id):
        parser.error("Ожидается --id вида ship_example")
    grox = args.id == "ship_grox"
    args.name = args.name or ("Корабль Гроксов" if grox else args.id)
    data = json.loads(SHIPS_JSON.read_text(encoding="utf-8")) if SHIPS_JSON.exists() else {"ships": []}
    ships = data["ships"]
    previous = next((s for s in ships if s["id"] == args.id), None)
    if previous and not previous.get("sourceMod", "").startswith("Spore"):
        parser.error(f"{args.id} занят моделью из другого источника")
    if grox and (args.inst != DEFAULT_INST or args.package != DEFAULT_SPORE_PKG):
        parser.error("Для другого корабля укажи отдельный --id")

    blobs = read_dbpf_entries(args.package, args.inst)
    gmdl_raw = blobs.get((0x00E6BCE5, 0x40656200))
    if not gmdl_raw:
        parser.error(f"Нет LOD0 для {args.inst:#x}. Открой корабль в Споропедии и выйди из игры.")

    subs = parse_gmdl(gmdl_raw)
    mat_out = export_spore_textures(blobs, args.id)

    bb_min = np.min(np.vstack([s["p"].min(axis=0) for s in subs]), axis=0)
    bb_max = np.max(np.vstack([s["p"].max(axis=0) for s in subs]), axis=0)
    center = (bb_min + bb_max) * 0.5
    extent = float(np.max(bb_max - bb_min)) or 1.0
    inv_scale = 1.0 / extent

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    bin_path = OUT_DIR / f"{args.id}.bin"
    buf = bytearray()
    sub_records = []
    total_tris = 0

    for sub in subs:
        p = ((sub["p"] - center) * inv_scale).astype("<f4")
        n = sub["n"].astype("<f4")
        ta = sub["ta"].astype("<f4")
        uv = sub["uv"].astype("<f4")
        use_u16 = len(p) <= 65535
        idx = sub["idx"].astype("<u2" if use_u16 else "<u4")
        total_tris += len(idx) // 3

        def append_chunk(arr: np.ndarray) -> int:
            while len(buf) % 4:
                buf.append(0)
            off = len(buf)
            buf.extend(arr.tobytes())
            return off

        sub_records.append({
            "name": sub["name"],
            "vertexCount": int(len(p)),
            "indexCount": int(len(idx)),
            "indexType": "u16" if use_u16 else "u32",
            "posOffset": append_chunk(p),
            "normOffset": append_chunk(n),
            "tangOffset": append_chunk(ta),
            "uvOffset": append_chunk(uv),
            "idxOffset": append_chunk(idx),
            "material": mat_out,
        })

    bin_path.write_bytes(bytes(buf))
    size_vec = ((bb_max - bb_min) * inv_scale).tolist()

    earth_x, earth_y = -9.35, 59.40
    if SOL_JSON.exists():
        sol = json.loads(SOL_JSON.read_text(encoding="utf-8"))
        for b in sol.get("bodies", []):
            if str(b.get("id")) == "3" or b.get("name") == "Земля":
                earth_x = float(b["x"])
                earth_y = float(b["y"])
                break

    x = round(earth_x - 10.5, 2)
    z = round(earth_y + (1.5 if grox else -8.0), 2)
    while any(abs(s["pos"][0]-x) < 5 and abs(s["pos"][2]-z) < 5 for s in ships if s != previous):
        x -= 6
    ship_rec = {
        "id": args.id,
        "name": args.name,
        "role": "Истребитель Гроксов (Spore)" if grox else "Корабль из редактора Spore",
        "sourceMod": "Spore" if args.png else f"Spore ({args.package.name} · {hex(args.inst)})",
        "isShip": True,
        "bin": str(bin_path.relative_to(ROOT / "sys3d")).replace("\\", "/"),
        "pos": [x, 1.6, z],
        "rotY": 0.7 if grox else -0.44,
        "length": 3.6,
        "spinY": 0.0,
        "bobAmp": 0.04,
        "fallbackColor": "#545d66",
        "empireColor": "#9a4dff",
        "emissiveColor": "#9ce8ff",
        "emissiveBoost": 2.2,
        "normSize": [round(float(v), 4) for v in size_vec],
        "triangles": int(total_tris),
        "note": "Модель из ресурсов Spore (.gmdl и .rast).",
        "submeshes": sub_records,
    }

    if previous:
        for field in ("name", "sourceMod", "bin", "normSize", "triangles", "submeshes"):
            previous[field] = ship_rec[field]
    else:
        ships.append(ship_rec)
    SHIPS_JSON.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    print(
        f"[OK] {args.id}: {len(sub_records)} submeshes, {total_tris} tris, "
        f"bin={bin_path.stat().st_size // 1024} KB, normSize={ship_rec['normSize']}"
    )


if __name__ == "__main__":
    main()
