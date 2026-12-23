import json
import math
import os
import re
import sys

import bpy

PREFIX = "PIA_BRIDGE_RESPONSE "
NAME_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$")
ADD_OPERATORS = {
    "CUBE": "primitive_cube_add",
    "SPHERE": "primitive_uv_sphere_add",
    "CYLINDER": "primitive_cylinder_add",
    "CONE": "primitive_cone_add",
    "PLANE": "primitive_plane_add",
}


class ActionError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def blender_version():
    return ".".join(str(part) for part in bpy.app.version)


def object_info(obj):
    return {
        "name": obj.name,
        "type": obj.type,
        "primitive": str(obj.get("pia_primitive", "")),
        "location": [float(value) for value in obj.location],
        "scale": [float(value) for value in obj.scale],
        "rotation": [float(value) for value in obj.rotation_euler],
    }


def vector(values, key, minimum, maximum, allow_minimum):
    if not isinstance(values, list) or len(values) != 3:
        raise ActionError("invalid_input", f"{key} must be an array of three numbers.")
    output = []
    for value in values:
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            raise ActionError("invalid_input", f"{key} must contain finite numbers.")
        if value > maximum or value < minimum or (value == minimum and not allow_minimum):
            raise ActionError("invalid_input", f"{key} is outside the allowed range.")
        output.append(float(value))
    return output


def inspect_scene(params):
    scene = bpy.context.scene
    return {
        "scene": scene.name,
        "file": bpy.data.filepath,
        "objects": [object_info(obj) for obj in scene.objects],
    }


def create_primitive(params):
    primitive = params.get("primitive")
    if not isinstance(primitive, str) or primitive not in ADD_OPERATORS:
        raise ActionError("invalid_input", "primitive must be one of CUBE, SPHERE, CYLINDER, CONE or PLANE.")
    name = params.get("name")
    if not isinstance(name, str) or not NAME_PATTERN.fullmatch(name):
        raise ActionError("invalid_input", "name must be 1 to 64 letters, digits, spaces, dots, underscores or hyphens.")
    location = vector(params.get("location", [0, 0, 0]), "location", -10000.0, 10000.0, True)
    scale = vector(params.get("scale", [1, 1, 1]), "scale", 0.0, 1000.0, False)
    if name in bpy.data.objects:
        raise ActionError("object_exists", f"An object named '{name}' already exists in the disposable scene.")
    operator = getattr(bpy.ops.mesh, ADD_OPERATORS[primitive])
    result = operator(location=tuple(location))
    if "FINISHED" not in result:
        raise ActionError("action_failed", "Blender did not finish creating the primitive.")
    obj = bpy.context.active_object
    if obj is None:
        raise ActionError("action_failed", "Blender created no active object.")
    obj.name = name
    obj.scale = tuple(scale)
    obj["pia_primitive"] = primitive
    bpy.context.view_layer.update()
    return {"object": object_info(obj)}


def save_scene(params):
    filepath = params.get("filepath")
    if not isinstance(filepath, str) or not os.path.isabs(filepath) or not filepath.lower().endswith(".blend"):
        raise ActionError("invalid_output", "A private absolute .blend staging path is required.")
    if os.path.lexists(filepath):
        raise ActionError("output_exists", "The staging output already exists.")
    if not os.path.isdir(os.path.dirname(filepath)):
        raise ActionError("invalid_output", "The output directory does not exist.")
    result = bpy.ops.wm.save_as_mainfile(filepath=filepath, check_existing=False, compress=False, copy=True)
    if "FINISHED" not in result or not os.path.isfile(filepath):
        raise ActionError("action_failed", "Blender did not save the disposable scene.")
    return {"filepath": filepath, "bytes": os.path.getsize(filepath), "scene": bpy.context.scene.name}


def dispatch(action, params):
    if action == "ping":
        return {"ready": True, "version": blender_version(), "scene": bpy.context.scene.name}
    if action == "inspect_scene":
        return inspect_scene(params)
    if action == "create_primitive":
        return create_primitive(params)
    if action == "save_scene":
        return save_scene(params)
    raise ActionError("unknown_action", "That action is not supported by the Blender bridge.")


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        request_id = None
        try:
            request = json.loads(line)
            request_id = request.get("id")
            action = request.get("action")
            params = request.get("params") or {}
            response = {"id": request_id, "ok": True, "result": dispatch(action, params)}
        except ActionError as error:
            response = {"id": request_id, "ok": False, "error": {"code": error.code, "message": str(error)}}
        except Exception as error:
            response = {"id": request_id, "ok": False, "error": {"code": "action_failed", "message": str(error)}}
        sys.stdout.write(PREFIX + json.dumps(response, separators=(",", ":")) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
