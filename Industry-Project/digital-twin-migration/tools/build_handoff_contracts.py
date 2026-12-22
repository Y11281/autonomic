#!/usr/bin/env python3
"""Build the machine-readable engineering handoff contracts from REAL manifest data.

Outputs (under contracts/):
  device-drive-contract.json   joints + bounds + in-scene instances + params (verified)
  plc-tag-inventory.json       every PLC tag verbatim from instance params (verified)
  protocol-binding.template.json  worksheet for the protocol analyst (UNVERIFIED template)

Nothing here invents geometry, addresses, or protocol bindings. Tag names, joint
limits, bounds and instance transforms are copied verbatim from data/manifest.json.
Semantic hints and suggested directions are labelled as suggestions to be confirmed.

Run:  python tools/build_handoff_contracts.py   (cwd = digital-twin-migration)
"""
import json
import os
from collections import Counter, defaultdict
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MANIFEST = os.path.join(ROOT, "data", "manifest.json")
OUT = os.path.join(ROOT, "contracts")

# Suggested semantics for a param field. These are interpretations, NOT verified
# protocol meanings; the protocol analyst must confirm against the live controller.
SEMANTIC = {
    "speedTag": "line / chain speed command (scalar)",
    "speedFpmTag": "line speed in feet-per-minute (alternate unit)",
    "runTag": "run command",
    "runningTag": "running feedback",
    "velocityTag": "axis velocity command",
    "pulseTag": "pulse / step command or count",
    "encoderTag": "encoder position feedback",
    "releaseTag": "release / let-go command",
    "fullTag": "buffer-full feedback",
    "countTag": "part-count feedback",
    "readTag": "reader trigger / read",
    "codeTag": "barcode code value",
    "popupTag": "lift / raise (popup) command",
    "lampTag": "stack-light / lamp output",
    "commandTag": "robot / job command",
    "executeTag": "robot / job execute",
    "doneTag": "operation-done feedback",
    "enableTag": "enable / servo-on",
    "gripperTag": "gripper open/close",
    "mutingLampTag": "safety muting lamp",
    "dispenseTag": "dispense command",
    "busyTag": "busy feedback",
    "bayTag": "bay selection",
    "levelTag": "level feedback",
    "startTag": "start command",
    "inPositionTag": "in-position feedback",
    "angleTag": "turntable angle (command or feedback - confirm)",
    "forkTag": "fork extend command",
}
for i in range(1, 5):
    SEMANTIC[f"in{i}Tag"] = f"digital input {i}"
    SEMANTIC[f"out{i}Tag"] = f"digital output {i}"

WRITE_FIELDS = {
    "speedTag", "speedFpmTag", "runTag", "velocityTag", "pulseTag", "releaseTag",
    "readTag", "popupTag", "lampTag", "commandTag", "executeTag", "enableTag",
    "gripperTag", "mutingLampTag", "dispenseTag", "startTag", "bayTag", "forkTag",
    "out1Tag", "out2Tag", "out3Tag", "out4Tag",
}


def semantic(field):
    return SEMANTIC.get(field, "unclassified - confirm with protocol analyst")


def direction(field):
    if field in WRITE_FIELDS:
        return "write (command) - suggested"
    if field == "angleTag":
        return "read/write - confirm"
    return "read (feedback) - suggested"


def main():
    with open(MANIFEST, encoding="utf-8") as fh:
        m = json.load(fh)
    models = m["models"]
    instances = m["instances"]
    now = datetime.now(timezone.utc).isoformat()

    by_key = {x["key"]: x for x in models}
    inst_by_key = defaultdict(list)
    for i in instances:
        if i.get("modelKey"):
            inst_by_key[i["modelKey"]].append(i)
    variants_by_pkg = defaultdict(list)
    for x in models:
        if x.get("kind") == "variants":
            variants_by_pkg[x.get("packageId")].append(x["key"])

    # ---- device-drive-contract ----
    devices = []
    for x in models:
        if not x.get("joints"):
            continue
        own = inst_by_key.get(x["key"], [])
        devices.append({
            "key": x["key"],
            "packageId": x.get("packageId"),
            "kind": x.get("kind"),
            "file": x.get("file"),
            "triangles": x.get("triangles"),
            "bounds": x.get("bounds"),
            "joints": x["joints"],
            "inScene": {
                "instanceCount": len(own),
                "instances": [
                    {"id": i["id"], "name": i.get("name"), "modelKey": i.get("modelKey"),
                     "position": i.get("position"), "rotation": i.get("rotation"),
                     "rotationOrder": i.get("rotationOrder", "YXZ"), "params": i.get("params")}
                    for i in own
                ],
            },
            "packageVariantKeys": variants_by_pkg.get(x.get("packageId"), []),
        })
    drive = {
        "schema": "digital-twin/device-drive-contract@1",
        "generatedFrom": "data/manifest.json",
        "generatedAt": now,
        "conventions": {
            "units": m.get("units", "metre"),
            "upAxis": m.get("upAxis", "Y"),
            "rotationOrder": "YXZ",
            "instanceTransformsAuthoritative": True,
            "note": "Exported GLB already contains instance transforms; NEVER re-apply manifest position/rotation.",
            "materials": ["MeshStandardMaterial", "MeshPhysicalMaterial"],
            "instancing": "EXT_mesh_gpu_instancing",
            "jointApplication": "prismatic -> set link node local position along joint.axis clamped to [min,max]; revolute -> rotate link node about joint.axis within [min,max]",
            "restPoses": "source/poses.json  (per-instance id -> {links:{linkName:{position,quaternion,scale}}})",
        },
        "deviceCount": len(devices),
        "devices": devices,
    }

    # ---- plc-tag-inventory + protocol template ----
    tag_rows = {}
    for i in instances:
        p = i.get("params") or {}
        pkg = i.get("packageId")
        for field, val in p.items():
            if not (field.endswith("Tag") or field.startswith("Arm")):
                continue
            if not isinstance(val, str) or not val:
                continue
            k = (pkg, field, val)
            row = tag_rows.setdefault(k, {
                "packageId": pkg, "paramField": field, "tag": val, "count": 0,
                "exampleInstance": {"id": i["id"], "name": i.get("name")},
            })
            row["count"] += 1
    tags = []
    for (pkg, field, val), row in sorted(tag_rows.items()):
        tags.append({
            "tag": val, "paramField": field, "packageId": pkg, "count": row["count"],
            "exampleInstance": row["exampleInstance"],
            "semantic": semantic(field),
            "suggestedDirection": direction(field),
        })
    inventory = {
        "schema": "digital-twin/plc-tag-inventory@1",
        "generatedFrom": "data/manifest.json (instance params, verbatim)",
        "generatedAt": now,
        "note": "Tag names/counts are verified from the manifest. 'semantic' and 'suggestedDirection' are interpretations to be confirmed by the protocol analyst. No protocol addresses are asserted here.",
        "distinctTagCount": len(tags),
        "tags": tags,
    }

    bindings = []
    for n, t in enumerate(tags, 1):
        bindings.append({
            "id": f"bind_{n:03d}",
            "packageId": t["packageId"], "tag": t["tag"], "paramField": t["paramField"],
            "drives": t["semantic"],
            "suggestedDirection": t["suggestedDirection"],
            "protocol": None, "address": None, "nodeId": None, "dataType": None,
            "scaling": None, "updateRateHz": None, "verified": False,
        })
    template = {
        "schema": "digital-twin/protocol-binding-template@1",
        "status": "TEMPLATE - UNVERIFIED. Protocol analyst must fill protocol/address/nodeId/dataType/scaling/updateRateHz and set verified=true only after checking against the live PLC / OPC server.",
        "generatedFrom": "contracts/plc-tag-inventory.json",
        "generatedAt": now,
        "instructions": [
            "Choose the real fieldbus per device (Modbus TCP / OPC UA / S7 / MQTT / other).",
            "For each binding fill address (register) or nodeId, dataType, scaling (raw->engineering units), updateRateHz.",
            "Confirm suggestedDirection against the controller; correct if wrong.",
            "Set verified=true only after a live read/write round-trip; keep a evidence reference.",
            "Emit the filled file as contracts/protocol-binding.json (do not overwrite this template).",
        ],
        "bindingCount": len(bindings),
        "bindings": bindings,
    }

    os.makedirs(OUT, exist_ok=True)
    for name, obj in [("device-drive-contract.json", drive),
                      ("plc-tag-inventory.json", inventory),
                      ("protocol-binding.template.json", template)]:
        with open(os.path.join(OUT, name), "w", encoding="utf-8") as fh:
            json.dump(obj, fh, ensure_ascii=False, indent=2)
    print("wrote", len(devices), "devices;", len(tags), "distinct tags;", len(bindings), "template bindings")


if __name__ == "__main__":
    main()