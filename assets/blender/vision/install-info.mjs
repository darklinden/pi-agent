import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const VISION_INSTALL_STATE_VERSION = 1;
export const VISION_INSTALL_STATE_FILE = "install-state.json";
export const VISION_ASSETS_DIR = path.dirname(fileURLToPath(import.meta.url));

export function managedVenvPython(venvDir, platform = process.platform) {
  return platform === "win32"
    ? path.join(venvDir, "Scripts", "python.exe")
    : path.join(venvDir, "bin", "python");
}

export function visionInstallLayout(homeDir, sharedRoot = homeDir) {
  const sharedVisionDir = path.join(sharedRoot, "vision");
  const venvDir = path.join(sharedVisionDir, "venv");
  const modelsDir = path.join(sharedVisionDir, "models");
  return {
    homeDir,
    sharedRoot,
    sharedVisionDir,
    venvDir,
    python: managedVenvPython(venvDir),
    modelsDir,
    modelsYml: path.join(modelsDir, "models.yml"),
    modelFile: path.join(modelsDir, "yolov5n.onnx"),
    labelsFile: path.join(modelsDir, "coco80.txt"),
    stateFile: path.join(sharedVisionDir, VISION_INSTALL_STATE_FILE),
    logFile: path.join(homeDir, "logs", "vision-install.log"),
    lockFile: path.join(sharedVisionDir, "requirements.lock"),
    docsFile: path.join(sharedVisionDir, "GPU-DIY.md"),
  };
}

function executableFile(file) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return false;
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function probeVisionRuntimeEnvironment(python, env = process.env) {
  const script = [
    "import json",
    "import cv2,numpy",
    "try:\n    import onnxruntime as o\n    ort=o.__version__\nexcept Exception:\n    ort=None",
    "print(json.dumps({'cv2':cv2.__version__,'numpy':numpy.__version__,'onnxruntime':ort}))",
  ].join("\n");
  const result = spawnSync(python, ["-c", script], {
    encoding: "utf8",
    env: { ...env, PYTHONNOUSERSITE: "1", PYTHONDONTWRITEBYTECODE: "1" },
    timeout: 120_000,
    windowsHide: true,
    maxBuffer: 1024 * 1024,
  });
  if (result.error || result.status !== 0) return null;
  try {
    const parsed = JSON.parse(String(result.stdout).trim().split(/\r?\n/).at(-1));
    return parsed &&
      typeof parsed.cv2 === "string" &&
      typeof parsed.numpy === "string" &&
      (parsed.onnxruntime === null || typeof parsed.onnxruntime === "string")
      ? parsed
      : null;
  } catch {
    return null;
  }
}

function pinnedModelSha256() {
  try {
    const pins = JSON.parse(fs.readFileSync(path.join(VISION_ASSETS_DIR, "model-pins.json"), "utf8"));
    return pins.models.find((entry) => entry.id === "yolov5n")?.sha256 ?? null;
  } catch {
    return null;
  }
}

function installedModelVerified(layout, raw) {
  const expected = pinnedModelSha256();
  if (!expected || raw.models?.modelSha256 !== expected) return false;
  if (![layout.modelFile, layout.modelsYml, layout.labelsFile, layout.docsFile].every((file) => fs.existsSync(file))) return false;
  try {
    return createHash("sha256").update(fs.readFileSync(layout.modelFile)).digest("hex") === expected;
  } catch {
    return false;
  }
}

export function readVisionInstallState(homeDir, sharedRoot = homeDir) {
  const layout = visionInstallLayout(homeDir, sharedRoot);
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(layout.stateFile, "utf8"));
  } catch {
    return null;
  }
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    raw.version !== VISION_INSTALL_STATE_VERSION ||
    raw.status !== "ready" ||
    raw.source !== "managed" ||
    path.resolve(String(raw.venv ?? "")) !== path.resolve(layout.venvDir) ||
    path.resolve(String(raw.python ?? "")) !== path.resolve(layout.python) ||
    !executableFile(layout.python)
  ) {
    return null;
  }
  if (!installedModelVerified(layout, raw)) return null;
  const environment = probeVisionRuntimeEnvironment(layout.python);
  if (
    !environment ||
    environment.cv2 !== raw.env?.cv2 ||
    environment.numpy !== raw.env?.numpy
  ) {
    return null;
  }
  return raw;
}

export function visionRuntimeReady(homeDir, sharedRoot = homeDir) {
  const layout = visionInstallLayout(homeDir, sharedRoot);
  return executableFile(layout.python) && probeVisionRuntimeEnvironment(layout.python) !== null;
}
