"""Read-only structural audit of the migrated glTF 2.0 binary assets.

Run with Python -I and pass the migration root plus a JSON output path outside
the model directories. This script never modifies a model or the manifest.
"""

from __future__ import annotations

import collections
import json
import struct
import sys
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath


def parse_glb(path: Path) -> tuple[dict, bytes, dict]:
    raw = path.read_bytes()
    info = {"actualBytes": len(raw)}
    if len(raw) < 12:
        raise ValueError("file is shorter than the GLB header")
    magic, version, declared_length = struct.unpack_from("<4sII", raw, 0)
    if magic != b"glTF":
        raise ValueError(f"bad GLB magic: {magic!r}")
    if version != 2:
        raise ValueError(f"unsupported GLB version: {version}")
    info["declaredBytes"] = declared_length
    if declared_length != len(raw):
        raise ValueError(f"declared length {declared_length} != actual length {len(raw)}")

    offset = 12
    document = None
    binary = b""
    chunks = []
    while offset < len(raw):
        if offset + 8 > len(raw):
            raise ValueError("truncated chunk header")
        chunk_length, chunk_type = struct.unpack_from("<I4s", raw, offset)
        offset += 8
        chunk_end = offset + chunk_length
        if chunk_end > len(raw):
            raise ValueError(f"chunk {chunk_type!r} exceeds file length")
        payload = raw[offset:chunk_end]
        chunks.append({"type": chunk_type.decode("ascii", "replace"), "bytes": chunk_length})
        if chunk_type == b"JSON":
            if document is not None:
                raise ValueError("multiple JSON chunks")
            document = json.loads(payload.decode("utf-8"))
        elif chunk_type == b"BIN\x00":
            if binary:
                raise ValueError("multiple BIN chunks")
            binary = payload
        offset = chunk_end
    if document is None:
        raise ValueError("missing JSON chunk")
    info["chunks"] = chunks
    return document, binary, info


def mesh_triangle_counts(document: dict) -> list[int]:
    accessors = document.get("accessors", [])
    counts = []
    for mesh in document.get("meshes", []):
        total = 0
        for primitive in mesh.get("primitives", []):
            if primitive.get("mode", 4) != 4:
                continue
            if "indices" in primitive:
                accessor_index = primitive["indices"]
            else:
                accessor_index = primitive.get("attributes", {}).get("POSITION")
            if accessor_index is None:
                continue
            if not isinstance(accessor_index, int) or not 0 <= accessor_index < len(accessors):
                raise ValueError(f"invalid primitive accessor index: {accessor_index!r}")
            total += accessors[accessor_index].get("count", 0) // 3
        counts.append(total)
    return counts


def rendered_triangle_count(document: dict, mesh_counts: list[int]) -> tuple[int, int]:
    """Expand mesh-node reuse and EXT_mesh_gpu_instancing like a renderer."""
    accessors = document.get("accessors", [])
    total = 0
    instanced_nodes = 0
    for node in document.get("nodes", []):
        mesh_index = node.get("mesh")
        if mesh_index is None:
            continue
        if not isinstance(mesh_index, int) or not 0 <= mesh_index < len(mesh_counts):
            raise ValueError(f"invalid node mesh index: {mesh_index!r}")
        multiplier = 1
        instancing = node.get("extensions", {}).get("EXT_mesh_gpu_instancing")
        if instancing is not None:
            accessor_index = instancing.get("attributes", {}).get("TRANSLATION")
            if not isinstance(accessor_index, int) or not 0 <= accessor_index < len(accessors):
                raise ValueError(f"invalid instancing TRANSLATION accessor: {accessor_index!r}")
            multiplier = accessors[accessor_index].get("count", 0)
            instanced_nodes += 1
        total += mesh_counts[mesh_index] * multiplier
    return total, instanced_nodes


def validate_buffers(document: dict, binary: bytes) -> list[str]:
    errors = []
    buffer_views = document.get("bufferViews", [])
    buffers = document.get("buffers", [])
    for index, view in enumerate(buffer_views):
        buffer_index = view.get("buffer")
        if buffer_index != 0:
            errors.append(f"bufferView[{index}] uses unsupported buffer {buffer_index!r}")
            continue
        start = view.get("byteOffset", 0)
        length = view.get("byteLength")
        if not isinstance(start, int) or not isinstance(length, int) or start < 0 or length < 0:
            errors.append(f"bufferView[{index}] has invalid offset/length")
        elif start + length > len(binary):
            errors.append(f"bufferView[{index}] range {start}+{length} exceeds BIN {len(binary)}")
    for index, buffer in enumerate(buffers):
        declared = buffer.get("byteLength")
        if buffer_index_is_binary(buffer) and isinstance(declared, int) and declared > len(binary):
            errors.append(f"buffer[{index}] declares {declared} bytes, BIN has {len(binary)}")
    for index, accessor in enumerate(document.get("accessors", [])):
        if "bufferView" not in accessor:
            continue
        view_index = accessor["bufferView"]
        if not isinstance(view_index, int) or not 0 <= view_index < len(buffer_views):
            errors.append(f"accessor[{index}] has invalid bufferView {view_index!r}")
            continue
        view = buffer_views[view_index]
        component_size = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}.get(accessor.get("componentType"))
        component_count = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT2": 4, "MAT3": 9, "MAT4": 16}.get(accessor.get("type"))
        count = accessor.get("count")
        if component_size is None or component_count is None or not isinstance(count, int) or count < 0:
            errors.append(f"accessor[{index}] has invalid type/count")
            continue
        element_size = component_size * component_count
        stride = view.get("byteStride", element_size)
        offset = accessor.get("byteOffset", 0)
        required = 0 if count == 0 else offset + stride * (count - 1) + element_size
        if offset < 0 or stride < element_size or required > view.get("byteLength", 0):
            errors.append(f"accessor[{index}] exceeds bufferView[{view_index}]")
    return errors


def buffer_index_is_binary(buffer: dict) -> bool:
    return "uri" not in buffer


def audit(root: Path) -> dict:
    manifest_path = root / "data" / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
    report = {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "root": str(root),
        "manifest": str(manifest_path),
        "units": manifest.get("units"),
        "upAxis": manifest.get("upAxis"),
        "declared": {
            "models": len(manifest.get("models", [])),
            "instances": len(manifest.get("instances", [])),
            "factory": manifest.get("factory"),
            "failures": manifest.get("failures"),
            "differences": manifest.get("differences"),
        },
        "models": [],
        "issues": [],
    }
    extension_counts = collections.Counter()
    required_extension_counts = collections.Counter()
    totals = collections.Counter()

    for model in manifest.get("models", []):
        status = model.get("status")
        totals[f"status:{status}"] += 1
        totals[f"kind:{model.get('kind')}"] += 1
        if status != "exported":
            continue
        key = model.get("key")
        relative = model.get("file")
        record = {
            "key": key,
            "packageId": model.get("packageId"),
            "kind": model.get("kind"),
            "file": relative,
            "manifestMeshes": model.get("meshes"),
            "manifestTriangles": model.get("triangles"),
            "manifestBytes": model.get("bytes"),
            "joints": model.get("joints", []),
        }
        report["models"].append(record)
        try:
            if not isinstance(relative, str):
                raise ValueError("missing file field")
            normalized = PurePosixPath(relative.replace("\\", "/"))
            if normalized.is_absolute() or ".." in normalized.parts:
                raise ValueError(f"unsafe model path: {relative!r}")
            path = (root / Path(*normalized.parts)).resolve()
            if not path.is_relative_to(root):
                raise ValueError(f"model path escapes root: {relative!r}")
            if not path.is_file():
                raise FileNotFoundError(str(path))
            document, binary, info = parse_glb(path)
            record.update(info)
            mesh_counts = mesh_triangle_counts(document)
            base_triangles = sum(mesh_counts)
            rendered_triangles, instanced_nodes = rendered_triangle_count(document, mesh_counts)
            record.update({
                "gltfMeshes": len(document.get("meshes", [])),
                "meshNodes": sum(1 for node in document.get("nodes", []) if "mesh" in node),
                "instancedNodes": instanced_nodes,
                "nodes": len(document.get("nodes", [])),
                "materials": len(document.get("materials", [])),
                "gltfTriangles": base_triangles,
                "renderedTriangles": rendered_triangles,
                "extensionsUsed": document.get("extensionsUsed", []),
                "extensionsRequired": document.get("extensionsRequired", []),
            })
            totals["baseTriangles"] += base_triangles
            totals["renderedTriangles"] += rendered_triangles
            totals["manifestTriangles"] += model.get("triangles", 0) or 0
            totals["actualBytes"] += info["actualBytes"]
            extension_counts.update(document.get("extensionsUsed", []))
            required_extension_counts.update(document.get("extensionsRequired", []))
            if model.get("bytes") is not None and model.get("bytes") != info["actualBytes"]:
                report["issues"].append({"severity": "warning", "type": "manifest-bytes-mismatch", "key": key, "manifest": model.get("bytes"), "actual": info["actualBytes"]})
            if model.get("triangles") is not None and model.get("triangles") != rendered_triangles:
                report["issues"].append({"severity": "warning", "type": "manifest-triangles-mismatch", "key": key, "manifest": model.get("triangles"), "rendered": rendered_triangles, "base": base_triangles})
            node_names = {node.get("name") for node in document.get("nodes", []) if node.get("name")}
            for joint in model.get("joints", []):
                if joint.get("link") not in node_names:
                    report["issues"].append({"severity": "error", "type": "missing-joint-link", "key": key, "joint": joint.get("name"), "link": joint.get("link")})
            external_resources = []
            for section in ("buffers", "images"):
                for index, item in enumerate(document.get(section, [])):
                    if "uri" in item:
                        external_resources.append({"section": section, "index": index, "uri": item["uri"]})
            record["externalResources"] = external_resources
            if external_resources:
                report["issues"].append({"severity": "warning", "type": "external-resources", "key": key, "resources": external_resources})
            buffer_errors = validate_buffers(document, binary)
            record["bufferErrors"] = buffer_errors
            for detail in buffer_errors:
                report["issues"].append({"severity": "error", "type": "buffer-range", "key": key, "detail": detail})
            if "KHR_materials_unlit" in document.get("extensionsUsed", []):
                report["issues"].append({"severity": "warning", "type": "unlit-material-extension", "key": key})
        except Exception as error:
            record["error"] = f"{type(error).__name__}: {error}"
            report["issues"].append({"severity": "error", "type": "glb-read", "key": key, "file": relative, "detail": record["error"]})

    report["totals"] = dict(totals)
    report["extensionUsage"] = dict(sorted(extension_counts.items()))
    report["requiredExtensionUsage"] = dict(sorted(required_extension_counts.items()))
    report["summary"] = {
        "exportedAudited": len(report["models"]),
        "errors": sum(1 for issue in report["issues"] if issue["severity"] == "error"),
        "warnings": sum(1 for issue in report["issues"] if issue["severity"] == "warning"),
        "readable": sum(1 for model in report["models"] if "error" not in model),
        "unreadable": sum(1 for model in report["models"] if "error" in model),
    }
    return report


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: audit_dt_glbs_20261113.py MIGRATION_ROOT OUTPUT_JSON")
    root = Path(sys.argv[1]).resolve()
    output = Path(sys.argv[2]).resolve()
    if output.is_relative_to(root / "models"):
        raise SystemExit("refusing to write into the model directory")
    report = audit(root)
    output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"summary": report["summary"], "totals": report["totals"], "extensionUsage": report["extensionUsage"], "requiredExtensionUsage": report["requiredExtensionUsage"], "output": str(output)}, ensure_ascii=False, indent=2))
    for issue in report["issues"]:
        print(json.dumps(issue, ensure_ascii=False))


if __name__ == "__main__":
    main()
