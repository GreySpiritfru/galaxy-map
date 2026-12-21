#!/usr/bin/env python3
"""Export Stellaris structure meshes and textures for sys3d, offline.

BIN paths and texture paths are relative to sys3d. Geometry and instance
positions use one bounding-box normalization per structure. Compound parts
keep their mesh pivots, with XYZ Euler angles in degrees and uniform scales.
"""

import argparse
import json
import re
from collections import Counter
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image

from build_ships_3d import ROOT, collect_submeshes, compute_tangents, parse_pdxmesh
from build_system_3d import DEFAULT_GAME, DEFAULT_MOD, blocks, field, section

SYS3D = ROOT / "sys3d"
OUT_DIR = SYS3D / "assets" / "structures"
DATA_OUT = SYS3D / "data" / "structures.json"
ORCHID_DIR = Path("gfx/models/ships/megastructures/yggdrasil")
TEST_SITE_DIR = Path("gfx/models/ships/megastructures/engineering_test_site")
TEXTURE_FIELDS = {"diff": "diffuse", "n": "normal", "spec": "specular"}


def named_block(path, kind, name):
    source = path.read_text(encoding="utf-8-sig")
    source = re.sub(r'("(?:\\.|[^"\\])*")|#[^\n]*', r"\1", source)
    for _, body in blocks(source, kind):
        if field(body, "name") == name:
            return body
    raise ValueError(f"{path.name}: missing {kind} {name}")


def mesh_settings(body):
    settings = {}
    for _, sub in blocks(body, "meshsettings"):
        key = (field(sub, "name"), int(field(sub, "index", "0")))
        overrides = {"shader": field(sub, "shader")}
        overrides.update({key: field(sub, f"texture_{kind}") for key, kind in TEXTURE_FIELDS.items()})
        settings[key] = {key: value for key, value in overrides.items() if value}
    return settings


def resize_channels(image, size):
    # Resizing individual channels avoids Pillow's premultiplied RGBA resampling.
    return Image.merge(image.mode, [band.resize(size, Image.Resampling.BILINEAR) for band in image.split()])


def encode_normal(image, size, is_dxt5nm, ship):
    rgba = np.asarray(image)
    red, green, blue, alpha = np.moveaxis(rgba, -1, 0)
    has_emissive = bool(is_dxt5nm and blue.max() > 25 and (ship or (blue > 20).mean() > 0.002))
    if is_dxt5nm:
        xy = np.stack((green, 255 - alpha), axis=-1)
    else:
        xy = rgba[:, :, :2]
    xy = xy.astype(np.float32) * (2.0 / 255.0) - 1.0
    if is_dxt5nm or blue.mean() < 20.0:
        z = np.sqrt(np.maximum(0.0, 1.0 - np.sum(xy * xy, axis=-1)))
    else:
        z = blue.astype(np.float32) * (2.0 / 255.0) - 1.0
    vectors = np.dstack((xy, z))
    if size != image.size:
        vectors = np.stack([
            np.asarray(Image.fromarray(channel).resize(size, Image.Resampling.BILINEAR))
            for channel in np.moveaxis(vectors, -1, 0)
        ], axis=-1)
        lengths = np.linalg.norm(vectors, axis=-1, keepdims=True)
        vectors /= np.maximum(lengths, 1e-8)
    encoded = np.rint((vectors * 0.5 + 0.5) * 255).clip(0, 255).astype(np.uint8)
    if has_emissive:
        encoded[:, :, 2] = np.asarray(Image.fromarray(blue).resize(size, Image.Resampling.BILINEAR))
    return Image.fromarray(encoded), has_emissive


class TextureExporter:
    def __init__(self, game, mod, stage):
        self.stage = stage
        self.search_roots = ((mod, mod / "gfx"), (game, game / "gfx/models"))
        self.indexes = {}
        self.cache = {}

    def find(self, filename, mesh):
        relative = Path(filename.replace("\\", "/"))
        candidate = mesh.parent / relative
        if candidate.is_file():
            return candidate
        for root, directory in self.search_roots:
            candidate = root / relative
            if candidate.is_file():
                return candidate
            if directory not in self.indexes:
                index = {}
                for path in sorted(directory.rglob("*.dds")):
                    index.setdefault(path.name.lower(), path)
                self.indexes[directory] = index
            found = self.indexes[directory].get(relative.name.lower())
            if found:
                return found
        raise FileNotFoundError(f"{mesh.name}: missing texture {filename}")

    def export(self, filename, mesh, kind, shader):
        source = self.find(filename, mesh)
        ship = kind == "normal" and shader == "PdxMeshShip"
        name = f"{source.stem.lower()}__{kind}.webp"
        target = OUT_DIR / "tex" / name
        key = (source.resolve(), ship)
        if name in self.cache:
            old_key, result = self.cache[name]
            if old_key != key:
                raise ValueError(f"Conflicting source textures or shader settings for {name}")
            return result

        with Image.open(source) as dds:
            image = dds.convert("RGBA")
            factor = min(1.0, 1024 / max(image.size))
            size = tuple(max(1, round(dimension * factor)) for dimension in image.size)
            emissive = False
            if kind == "normal":
                # The catalog's packed normals use BC3/DXT5, including flat
                # glass/lights whose alpha stays at 128 across the whole DDS.
                is_dxt5nm = dds.pixel_format in {"DXT5", "BC3"} and np.asarray(image.getchannel("A")).mean() < 220
                image, emissive = encode_normal(image, size, is_dxt5nm, ship)
            elif size != image.size:
                if kind == "specular":
                    image = resize_channels(image, size)
                else:
                    image = image.resize(size, Image.Resampling.LANCZOS)

        image.save(self.stage / "tex" / name, "WEBP", quality=88, method=4,
                   lossless=kind != "diffuse", exact=kind == "specular")
        result = target.relative_to(SYS3D).as_posix(), emissive
        self.cache[name] = key, result
        return result


def load_mesh(path, textures, settings=None, emissive_submesh=None):
    settings = dict(settings or {})
    submeshes = []
    shape_indices = Counter()
    for sub in collect_submeshes(parse_pdxmesh(path)):
        name = sub["name"]
        raw = sub["mat"]
        override = settings.pop((name, shape_indices[name]), {})
        shape_indices[name] += 1
        if raw["shader"] == "Collision":
            continue
        raw = raw | override
        shader = raw["shader"]
        if shader == "Collision" or (name.startswith(("pCubeShape", "c_bodyShape")) and not raw["diff"]):
            continue
        emissive_only = name == emissive_submesh
        material = {
            "shader": shader,
            "normalHasEmissive": False,
            "alphaBlend": shader in {"PdxMeshClouds", "AlphaBlendNoDepth"},
            "additive": False,
            "doubleSided": shader == "AlphaBlendNoDepth",
            "emissiveOnly": emissive_only,
        }
        if emissive_only:
            material["emissiveBoost"] = 2.0
        for key, kind in TEXTURE_FIELDS.items():
            filename = raw[key]
            if not filename:
                raise ValueError(f"{path.name}/{name}: missing {kind} texture")
            material[kind], emissive = textures.export(filename, path, kind, shader)
            if kind == "normal":
                material["normalHasEmissive"] = emissive

        pos = np.asarray(sub["p"], dtype=np.float32).reshape(-1, 3)
        normals = np.asarray(sub["n"], dtype=np.float32).reshape(-1, 3)
        uv = np.asarray(sub["u0"], dtype=np.float32).reshape(-1, 2)
        indices = np.asarray(sub["tri"], dtype=np.int64)
        if (len(normals) != len(pos) or len(uv) != len(pos) or not len(indices)
                or len(indices) % 3 or indices.min() < 0 or indices.max() >= len(pos)):
            raise ValueError(f"{path.name}/{name}: invalid vertex or triangle attributes")
        # Packed normal Y already uses the sign expected by the game's TBN.
        # V flips for image sampling, while the tangent frame stays in mesh space.
        if sub["ta"] and len(sub["ta"]) == 4 * len(pos):
            tangents = np.asarray(sub["ta"], dtype=np.float32).reshape(-1, 4)
        else:
            tangents = compute_tangents(pos, normals, uv, indices)
        uv[:, 1] = 1.0 - uv[:, 1]
        submeshes.append((name, material, pos, normals, tangents, uv, indices))
    if not submeshes or settings:
        raise ValueError(f"{path.name}: no renderable geometry or unmatched meshsettings {list(settings)}")
    return submeshes


@dataclass
class Instance:
    pos: np.ndarray
    # Paradox locators store yaw, pitch, roll; the output stores XYZ Euler.
    rot_deg: tuple[float, float, float]
    scale: float

    def rotation(self):
        x, y, z = np.radians(self.rot_deg)
        cx, cy, cz = np.cos((x, y, z))
        sx, sy, sz = np.sin((x, y, z))
        rx = np.array(((1, 0, 0), (0, cx, -sx), (0, sx, cx)))
        ry = np.array(((cy, 0, sy), (0, 1, 0), (-sy, 0, cy)))
        rz = np.array(((cz, -sz, 0), (sz, cz, 0), (0, 0, 1)))
        return rx @ ry @ rz

    def record(self, origin, extent):
        return {
            "pos": ((self.pos - origin) / extent).round(9).tolist(),
            "rotDeg": self.rot_deg,
            "scale": self.scale,
        }


def locators(entity, child_name, scale):
    positions = {}
    for _, locator in blocks(entity, "locator"):
        xyz = np.array(section(locator, "position").split(), dtype=float)
        yaw, pitch, roll = map(float, section(locator, "rotation").split())
        positions[field(locator, "name")] = Instance(xyz, (pitch, yaw, roll), scale)
    return [positions[key] for _, attach in blocks(entity, "attach")
            for key in positions if field(attach, key) == child_name]


def write_bin(stage, part_id, mesh, origin, extent):
    binary = bytearray()
    records = []
    for name, material, pos, normals, tangents, uv, indices in mesh:
        use_u16 = indices.max() <= 65535
        record = {"name": name, "vertexCount": len(pos), "indexCount": len(indices),
                  "indexType": "u16" if use_u16 else "u32", "material": material}
        arrays = {
            "pos": ((pos - origin) / extent).astype("<f4"),
            "norm": normals.astype("<f4"),
            "tang": tangents.astype("<f4"),
            "uv": uv.astype("<f4"),
            "idx": indices.astype("<u2" if use_u16 else "<u4"),
        }
        for attr, array in arrays.items():
            binary.extend(b"\0" * (-len(binary) % 4))
            record[f"{attr}Offset"] = len(binary)
            binary.extend(array.tobytes())
        records.append(record)
    filename = f"{part_id}.bin"
    (stage / filename).write_bytes(binary)
    return {"bin": (OUT_DIR / filename).relative_to(SYS3D).as_posix(), "submeshes": records}


def structure(stage, model_id, source, parts):
    minima, maxima = [], []
    for _, mesh, instances in parts:
        points = np.vstack([sub[2] for sub in mesh])
        for instance in instances:
            transformed = points @ instance.rotation().T * instance.scale + instance.pos
            minima.append(transformed.min(axis=0))
            maxima.append(transformed.max(axis=0))
    lo = np.min(minima, axis=0)
    hi = np.max(maxima, axis=0)
    origin = (hi + lo) / 2
    extent = float(max(hi - lo))
    if not np.isfinite(extent) or extent <= 0:
        raise ValueError(f"{model_id}: invalid bounding box")
    result = {"id": model_id, "source": source, "normSize": ((hi - lo) / extent).round(9).tolist(),
              "triangles": 0, "uniqueTriangles": 0}
    converted_parts = []
    for part_id, mesh, instances in parts:
        compound = len(parts) > 1
        record = write_bin(stage, part_id, mesh, 0 if compound else origin, extent)
        count = sum(sub["indexCount"] // 3 for sub in record["submeshes"])
        result["triangles"] += count * len(instances)
        result["uniqueTriangles"] += count
        if compound:
            record["id"] = part_id
            record["instances"] = [instance.record(origin, extent) for instance in instances]
        converted_parts.append(record)
    if len(parts) > 1:
        result["parts"] = converted_parts
    else:
        result.update(converted_parts[0])
    return result


def build(game, mod, stage):
    textures = TextureExporter(game, mod, stage)
    orchid_settings = mesh_settings(named_block(mod / ORCHID_DIR / "giga_yggdrasil_orchid.asset",
                                                "entity", "yggdrasil_phase_03_entity"))
    identity = [Instance(np.zeros(3), (0.0, 0.0, 0.0), 1.0)]
    models = {}
    for model_id, root, rel, settings, emissive_submesh in (
        ("pc_broken", game, "gfx/models/planets/barren_planet_01_destroyed.mesh", None, None),
        ("pc_habitat", game, "gfx/models/ships/mammalian_01/mammalian_01_orbital_station.mesh", None, None),
        ("yggdrasil_orchid_3", mod, (ORCHID_DIR / "yggdrasil_phase_03.mesh").as_posix(),
         orchid_settings, "lights_p3"),
    ):
        mesh = load_mesh(root / rel, textures, settings, emissive_submesh)
        source = f"{'MOD' if root == mod else 'GAME'}:{rel}"
        models[model_id] = structure(stage, model_id, source, [(model_id, mesh, identity)])

    asset = TEST_SITE_DIR / "giga_eng_test_site.asset"
    parent = named_block(mod / asset, "entity", "eng_megabase_station_1_ruined")
    ring_name = "eng_megabase_ring_ruined"
    segment_name = "giga_ringworld_tech_damaged_entity"
    node_name = "engineering_station_part_broken_entity"
    ring = named_block(mod / asset, "entity", ring_name)
    segment = named_block(mod / asset, "entity", segment_name)
    node = named_block(mod / asset, "entity", node_name)
    parent_scale = float(field(parent, "scale"))
    ring_scale = float(field(ring, "scale"))
    segment_scale = float(field(segment, "scale"))
    node_scale = float(field(node, "scale"))
    ring_locators = locators(parent, ring_name, ring_scale)
    segment_locators = locators(ring, segment_name, segment_scale)
    node_locators = locators(parent, node_name, node_scale)
    if (len(ring_locators), len(segment_locators), len(node_locators)) != (2, 12, 2):
        raise ValueError("The ruined test site must have two rings of 12 segments and two nodes")

    segments = []
    for outer in ring_locators:
        for inner in segment_locators:
            # The outer pitch is about X and the segment yaw is about local Y.
            if any(outer.rot_deg[1:]) or inner.rot_deg[0] or inner.rot_deg[2]:
                raise ValueError("Unexpected ring locator rotation axes")
            pos = outer.pos + outer.rotation() @ (inner.pos * outer.scale)
            rot = (outer.rot_deg[0], inner.rot_deg[1], 0.0)
            segments.append(Instance(pos * parent_scale, rot, outer.scale * inner.scale * parent_scale))
    nodes = [Instance(node.pos * parent_scale, node.rot_deg, node.scale * parent_scale) for node in node_locators]

    gfx = named_block(mod / TEST_SITE_DIR / "giga_eng_test_site.gfx", "pdxmesh", field(node, "pdxmesh"))
    node_mesh = load_mesh(game / field(gfx, "file"), textures, mesh_settings(gfx))
    ring_mesh = load_mesh(game / "gfx/models/planets/ringworld_tech_damaged.mesh", textures)
    model_id = "macro_test_site_ruined"
    models[model_id] = structure(stage, model_id, f"MOD:{asset.as_posix()}#eng_megabase_station_1_ruined", [
        (f"{model_id}_segment", ring_mesh, segments),
        (f"{model_id}_node", node_mesh, nodes),
    ])
    return {"structures": models}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--game-dir", type=Path, default=DEFAULT_GAME)
    parser.add_argument("--mod-dir", type=Path, default=DEFAULT_MOD)
    parser.add_argument("--rebuild", action="store_true", help="Replace outputs even when byte-identical")
    args = parser.parse_args()
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    (OUT_DIR / "tex").mkdir(exist_ok=True)
    DATA_OUT.parent.mkdir(parents=True, exist_ok=True)
    index = build(args.game_dir, args.mod_dir, OUT_DIR)
    DATA_OUT.write_text(json.dumps(index, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for model in index["structures"].values():
        print(f"{model['id']}: {model['triangles']:,} triangles ({model['uniqueTriangles']:,} stored)")


if __name__ == "__main__":
    main()
