import fs from "node:fs";
import path from "node:path";
import {
  errorCode,
  errorMessage,
  isBoolean,
  isNumber,
  isRecord,
  isString,
} from "./json.mjs";
import { isModelId } from "./models.mjs";

export const RUNTIME_SNAPSHOT_VERSION = 1;
export const RUNTIME_SNAPSHOT_FILE = "runtime.json";
export const RUNTIME_STATE_FILE = "runtime-state.json";

export const DNN_BACKENDS = ["opencv", "onnxruntime"];

export const DNN_DEVICES = ["cpu", "auto", "gpu"];


export const DEFAULT_DNN_VALUES = Object.freeze({
  dnn: false,
  python: "",
  venv: "",
  model: "yolov5n",
  backend: "opencv",
  device: "cpu",
});


function configError(message, extra = {}) {
  return { code: "dnn_config_invalid", message, ...extra };
}


const DNN_STRING_FIELDS = ["python", "venv", "model"];

export function visionDir(homeDir) {
  return path.join(homeDir, "vision");
}

export function runtimeSnapshotPath(homeDir) {
  return path.join(visionDir(homeDir), RUNTIME_SNAPSHOT_FILE);
}

export function runtimeStatePath(homeDir) {
  return path.join(visionDir(homeDir), RUNTIME_STATE_FILE);
}

export function writeFileAtomic(file, data, mode = 0o600) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(
    dir,
    "." +
      path.basename(file) +
      ".tmp-" +
      String(process.pid) +
      "-" +
      Math.random().toString(36).slice(2, 10),
  );
  try {
    fs.writeFileSync(tmp, data, { encoding: "utf8", mode });
    try {
      const fd = fs.openSync(tmp, "r+");
      try {
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
    } catch {
    }
    fs.renameSync(tmp, file);
    try {
      const dirFd = fs.openSync(dir, "r");
      try {
        fs.fsyncSync(dirFd);
      } finally {
        fs.closeSync(dirFd);
      }
    } catch {
    }
  } catch (e) {
    try {
      fs.unlinkSync(tmp);
    } catch {
    }
    throw e;
  }
}

function readLayerString(layer, key, label, fallback) {
  const raw = layer[key];
  if (raw === undefined || raw === null) return { ok: true, value: fallback };
  if (!isString(raw)) {
    return {
      ok: false,
      error: configError(label + " must be a string", { path: label }),
    };
  }
  return { ok: true, value: raw };
}

function readEnum(raw, allowed, fallback, label) {
  if (raw === undefined || raw === null) return { ok: true, value: fallback };
  if (isString(raw) && allowed.includes(raw)) {
    return { ok: true, value: raw };
  }
  return {
    ok: false,
    error: configError(label + " must be one of " + allowed.join(" | "), {
      path: label,
    }),
  };
}

function readConfigLayer(raw, label) {
  if (raw === undefined || raw === null)
    return { ok: true, values: {}, touched: false };
  if (!isRecord(raw)) return { ok: true, values: {}, touched: false };

  const features = isRecord(raw.features) ? raw.features : {};
  const vision = isRecord(raw.vision) ? raw.vision : {};
  const topDnn = isRecord(raw.dnn) ? raw.dnn : {};
  const nestedDnn = isRecord(vision.dnn) ? vision.dnn : {};
  const dnnBlock = Object.keys(nestedDnn).length > 0 ? nestedDnn : topDnn;

  const values = {};
  let touched = false;

  const dnnRaw =
    features.dnn !== undefined
      ? features.dnn
      : typeof raw.dnn === "boolean"
        ? raw.dnn
        : undefined;
  if (dnnRaw !== undefined) {
    if (!isBoolean(dnnRaw)) {
      return {
        ok: false,
        error: configError(label + ".features.dnn must be a boolean", {
          path: label,
        }),
      };
    }
    values.dnn = dnnRaw;
    touched = true;
  }

  for (const key of DNN_STRING_FIELDS) {
    const rawValue = vision[key];
    if (rawValue === null) {
      values[key] = "";
      touched = true;
      continue;
    }
    const read = readLayerString(vision, key, label + ".vision." + key, "");
    if (!read.ok) return read;
    if (read.value !== "") {
      if (key === "model" && !isModelId(read.value)) {
        return {
          ok: false,
          error: configError(
            label +
              ".vision.model 必须是模型 id（" +
              MODEL_ID_HINT +
              "），不能是路径或 URL",
            { path: label + ".vision.model" },
          ),
        };
      }
      values[key] = read.value;
      touched = true;
    } else if (rawValue !== undefined) {
      touched = true;
    }
  }

  const backend = readEnum(
    dnnBlock.backend,
    DNN_BACKENDS,
    "opencv",
    label + ".vision.dnn.backend",
  );
  if (!backend.ok) return backend;
  if (dnnBlock.backend !== undefined) {
    values.backend = backend.value;
    touched = true;
  }
  const device = readEnum(
    dnnBlock.device,
    DNN_DEVICES,
    "cpu",
    label + ".vision.dnn.device",
  );
  if (!device.ok) return device;
  if (dnnBlock.device !== undefined) {
    values.device = device.value;
    touched = true;
  }
  return { ok: true, values, touched };
}

function applyValues(target, partial) {
  if (partial.dnn !== undefined) target.dnn = partial.dnn;
  if (partial.python !== undefined) target.python = partial.python;
  if (partial.venv !== undefined) target.venv = partial.venv;
  if (partial.model !== undefined) {
    target.model =
      partial.model === "" ? DEFAULT_DNN_VALUES.model : partial.model;
  }
  if (partial.backend !== undefined) target.backend = partial.backend;
  if (partial.device !== undefined) target.device = partial.device;
}

const MODEL_ID_HINT = "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$";

const ENV_ON = new Set(["on", "1", "true"]);
const ENV_OFF = new Set(["off", "0", "false"]);

export function mergeDnnValues(input) {
  const values = { ...DEFAULT_DNN_VALUES };
  let source = "default";

  const file = readConfigLayer(input.file, "config file");
  if (!file.ok) return file;
  if (file.touched) {
    applyValues(values, file.values);
    source = "file";
  }

  const plugin = readConfigLayer(input.plugin, "plugin settings");
  if (!plugin.ok) return plugin;
  if (plugin.touched) {
    applyValues(values, plugin.values);
    source = "plugin";
  }

  if (input.snapshot) {
    const snapValues = input.snapshot.values;
    for (const key of DNN_STRING_FIELDS) {
      if (snapValues[key] !== "") values[key] = snapValues[key];
    }
    values.dnn = snapValues.dnn;
    values.backend = snapValues.backend;
    values.device = snapValues.device;
    for (const key of input.snapshot.cleared ?? []) {
      values[key] = key === "model" ? DEFAULT_DNN_VALUES.model : "";
    }
    source = "runtime";
  }

  let envLocked = false;
  const rawEnv = input.env?.PIA_BLENDER_DNN;
  if (rawEnv !== undefined) {
    const v = String(rawEnv).trim().toLowerCase();
    if (ENV_ON.has(v)) {
      values.dnn = true;
      envLocked = true;
    } else if (ENV_OFF.has(v)) {
      values.dnn = false;
      envLocked = true;
    }
  }
  return { ok: true, values, envLocked, source };
}

export function serializeRuntimeSnapshot(snapshot) {
  const v = snapshot.values;
  const cleared = new Set(snapshot.cleared ?? []);
  return {
    version: RUNTIME_SNAPSHOT_VERSION,
    revision: snapshot.revision,
    updatedAt: snapshot.updatedAt,
    features: { dnn: v.dnn },
    vision: {
      python: cleared.has("python") ? null : v.python,
      venv: cleared.has("venv") ? null : v.venv,
      model: cleared.has("model") ? null : v.model,
      dnn: { backend: v.backend, device: v.device },
    },
  };
}

export function parseRuntimeSnapshot(raw) {
  if (!isRecord(raw)) {
    return {
      ok: false,
      error: configError("runtime.json must be a JSON object"),
    };
  }
  const version = raw.version;
  if (version !== RUNTIME_SNAPSHOT_VERSION) {
    return {
      ok: false,
      error: configError(
        "runtime.json version must be " +
          String(RUNTIME_SNAPSHOT_VERSION) +
          ", got " +
          String(version),
      ),
    };
  }
  const revision = raw.revision;
  if (!isNumber(revision) || !Number.isInteger(revision) || revision <= 0) {
    return {
      ok: false,
      error: configError("runtime.json revision must be a positive integer"),
    };
  }
  if (!isString(raw.updatedAt) || !raw.updatedAt) {
    return {
      ok: false,
      error: configError(
        "runtime.json updatedAt must be an ISO timestamp string",
      ),
    };
  }

  if (raw.features !== undefined && !isRecord(raw.features)) {
    return {
      ok: false,
      error: configError("runtime.json features must be an object"),
    };
  }
  const features = isRecord(raw.features) ? raw.features : {};
  if (features.dnn !== undefined && !isBoolean(features.dnn)) {
    return {
      ok: false,
      error: configError("runtime.json features.dnn must be a boolean"),
    };
  }

  if (raw.vision !== undefined && !isRecord(raw.vision)) {
    return {
      ok: false,
      error: configError("runtime.json vision must be an object"),
    };
  }
  const vision = isRecord(raw.vision) ? raw.vision : {};
  if (vision.dnn !== undefined && !isRecord(vision.dnn)) {
    return {
      ok: false,
      error: configError("runtime.json vision.dnn must be an object"),
    };
  }
  const dnn = isRecord(vision.dnn)
    ? vision.dnn
    : isRecord(raw.dnn)
      ? raw.dnn
      : {};

  const values = { ...DEFAULT_DNN_VALUES };
  const cleared = [];
  for (const key of DNN_STRING_FIELDS) {
    if (vision[key] === null) {
      cleared.push(key);
      values[key] = "";
      continue;
    }
    const read = readLayerString(vision, key, "runtime.json vision." + key, "");
    if (!read.ok) return read;
    if (key === "model" && read.value !== "" && !isModelId(read.value)) {
      return {
        ok: false,
        error: configError(
          "runtime.json vision.model 必须是模型 id（" +
            MODEL_ID_HINT +
            "），不能是路径或 URL",
          { path: "runtime.json vision.model" },
        ),
      };
    }
    values[key] = read.value;
  }
  const backend = readEnum(
    dnn.backend,
    DNN_BACKENDS,
    "opencv",
    "runtime.json vision.dnn.backend",
  );
  if (!backend.ok) return backend;
  values.backend = backend.value;
  const device = readEnum(
    dnn.device,
    DNN_DEVICES,
    "cpu",
    "runtime.json vision.dnn.device",
  );
  if (!device.ok) return device;
  values.device = device.value;
  values.dnn = features.dnn === true;

  return {
    ok: true,
    snapshot: {
      version: RUNTIME_SNAPSHOT_VERSION,
      revision: Math.trunc(revision),
      updatedAt: raw.updatedAt,
      values,
      ...(cleared.length ? { cleared } : {}),
    },
  };
}

export function readRuntimeSnapshot(homeDir) {
  const file = runtimeSnapshotPath(homeDir);
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (errorCode(e) === "ENOENT") return { ok: true, snapshot: null };
    return {
      ok: false,
      error: configError("cannot read " + file + ": " + errorMessage(e), {
        path: file,
      }),
    };
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return {
      ok: false,
      error: configError("runtime.json is not valid JSON: " + file, {
        path: file,
      }),
    };
  }
  const parsed = parseRuntimeSnapshot(raw);
  if (!parsed.ok) {
    return {
      ok: false,
      error: {
        ...parsed.error,
        path: file,
        message: parsed.error.message + " (" + file + ")",
      },
    };
  }
  return parsed;
}

export function writeRuntimeSnapshot(homeDir, snapshot) {
  const file = runtimeSnapshotPath(homeDir);
  writeFileAtomic(
    file,
    JSON.stringify(serializeRuntimeSnapshot(snapshot), null, 2) + "\n",
  );
}

export function nextRevision(previous, now) {
  const prev = isNumber(previous) && previous > 0 ? Math.trunc(previous) : 0;
  const ts = isNumber(now) ? Math.trunc(now) : Date.now();
  return Math.max(ts, prev + 1);
}

const DEFAULT_DOCS = ["assets/blender/vision/GPU-DIY.md"];

function requiresWorkerRestart(active, target) {
  if (!active) return false;
  if (active.python !== target.python || active.venv !== target.venv)
    return true;
  if (!active.dnn && !target.dnn) return false;
  return active.backend !== target.backend || active.device !== target.device;
}

function diffReason(active, target) {
  if (!active) return "first_apply";
  if (active.python !== target.python || active.venv !== target.venv)
    return "worker_env";
  if (active.backend !== target.backend) return "backend";
  if (active.device !== target.device) return "device";
  if (active.model !== target.model) return "model";
  if (active.dnn !== target.dnn) return "dnn";
  return "none";
}

export function serializeRuntimeState(state, updatedAt) {
  return {
    version: 1,
    updatedAt,
    activeRevision: state.activeRevision,
    pendingRevision: state.pendingRevision,
    phase: state.phase,
    waitingFor: state.waitingFor,
    lastSwitchError: state.lastSwitchError,
    previous: state.previous,
    active: state.active,
    pending: state.pending,
    previousRevision: state.previousRevision,
    envLocked: state.envLocked,
    source: state.source,
    docs: state.docs,
  };
}

function cloneState(state) {
  return JSON.parse(JSON.stringify(state));
}

function storeSync(core) {
  core.loadError = null;
  const read = readRuntimeSnapshot(core.homeDir);
  core.snapshot = read.ok ? read.snapshot : null;
  if (!read.ok) core.loadError = read.error;
  if (core.loadError) {
    const fallback = mergeDnnValues({
      snapshot: null,
      file: core.fileConfig,
      plugin: core.pluginConfig,
      env: core.env,
    });
    if (fallback.ok) {
      core.merged = fallback.values;
      core.envLocked = fallback.envLocked;
      core.source = fallback.source;
    }
    return;
  }
  const result = mergeDnnValues({
    snapshot: core.snapshot,
    file: core.fileConfig,
    plugin: core.pluginConfig,
    env: core.env,
  });
  if (!result.ok) {
    core.loadError = result.error;
    return;
  }
  core.merged = result.values;
  core.envLocked = result.envLocked;
  core.source = result.source;
  core.state.envLocked = core.envLocked;
  core.state.source = core.source;
  if (!core.state.active) {
    core.state.active = { revision: 0, values: { ...core.merged } };
    core.state.activeRevision = 0;
  }
}

function storePersist(core) {
  try {
    writeFileAtomic(
      runtimeStatePath(core.homeDir),
      JSON.stringify(
        serializeRuntimeState(core.state, new Date(core.now()).toISOString()),
        null,
        2,
      ) + "\n",
    );
  } catch {
  }
}

function storeOutcome(core, status, reason, needsWorkerRestart) {
  return {
    status,
    reason,
    needsWorkerRestart,
    activeRevision: core.state.activeRevision,
    pendingRevision: core.state.pendingRevision,
    previousRevision: core.state.previousRevision,
  };
}

function storeCommitSnapshot(core, target, values) {
  const prev = core.state.active;
  if (prev && prev.revision > 0 && prev.revision !== target.revision)
    core.state.previous = prev;
  core.state.active = { revision: target.revision, values: { ...values } };
  core.state.activeRevision = target.revision;
  core.state.previousRevision = core.state.previous?.revision ?? null;
  core.state.pending = null;
  core.state.pendingRevision = null;
  core.state.phase = "idle";
  core.state.waitingFor = null;
  core.state.lastSwitchError = null;
  storePersist(core);
}

function storeFailInvalid(core, error) {
  core.state.phase = "failed";
  core.state.lastSwitchError = { code: error.code, message: error.message };
  storePersist(core);
  return storeOutcome(core, "invalid", "none", false);
}

function storeReconcile(core, input) {
  storeSync(core);
  if (core.state.phase === "switching")
    return storeOutcome(core, "switching", "none", false);
  if (core.loadError) return storeFailInvalid(core, core.loadError);

  if (!core.snapshot) {
    if (!core.state.active) {
      core.state.active = { revision: 0, values: { ...core.merged } };
      storePersist(core);
    }
    return storeOutcome(core, "idle", "none", false);
  }

  const snap = core.snapshot;
  const pendingRevision = core.state.pendingRevision;
  if (pendingRevision !== null && snap.revision < pendingRevision) {
    return storeOutcome(
      core,
      core.state.phase === "pending" ? "pending" : "stale",
      "none",
      false,
    );
  }
  if (snap.revision <= core.state.activeRevision && pendingRevision === null) {
    return storeOutcome(core, "stale", "none", false);
  }
  if (
    snap.revision <= core.state.activeRevision &&
    pendingRevision !== null &&
    snap.revision !== pendingRevision
  ) {
    return storeOutcome(core, "stale", "none", false);
  }

  const activeValues = core.state.active?.values ?? null;
  const target = core.merged;
  const reason = diffReason(activeValues, target);
  const restart =
    requiresWorkerRestart(activeValues, target) && input.workerRunning === true;

  if (
    core.state.phase === "failed" &&
    core.state.lastSwitchError?.code === "dnn_config_switch_failed" &&
    core.state.pendingRevision === snap.revision
  ) {
    return storeOutcome(core, "failed", reason, false);
  }

  if (!restart) {
    storeCommitSnapshot(core, snap, target);
    return storeOutcome(core, "committed", reason, false);
  }

  if (core.state.pendingRevision !== snap.revision) {
    core.state.lastSwitchError = null;
  }
  core.state.pending = { revision: snap.revision, values: { ...target } };
  core.state.pendingRevision = snap.revision;
  core.state.phase = "pending";
  core.state.waitingFor = input.inFlight ?? core.state.waitingFor;
  if (input.inFlight) core.state.waitingFor = input.inFlight;
  storePersist(core);
  return storeOutcome(
    core,
    input.inFlight ? "pending" : "switch_required",
    reason,
    true,
  );
}

function storeBeginSwitch(core) {
  if (core.state.phase !== "pending" || !core.state.pending) {
    throw new Error(
      "vision runtime-config: beginSwitch requires a pending revision",
    );
  }
  core.state.phase = "switching";
  storePersist(core);
}

function storeCommitActive(core) {
  const pending = core.state.pending;
  if (!pending)
    throw new Error(
      "vision runtime-config: commitActive requires a pending revision",
    );
  const prev = core.state.active;
  if (prev && prev.revision > 0 && prev.revision !== pending.revision)
    core.state.previous = prev;
  core.state.active = {
    revision: pending.revision,
    values: { ...pending.values },
  };
  core.state.activeRevision = pending.revision;
  core.state.previousRevision = core.state.previous?.revision ?? null;
  core.state.pending = null;
  core.state.pendingRevision = null;
  core.state.phase = "idle";
  core.state.waitingFor = null;
  core.state.lastSwitchError = null;
  storePersist(core);
}

function storeFailSwitch(core, code, message) {
  core.state.phase = "failed";
  core.state.lastSwitchError = { code, message };
  core.state.waitingFor = null;
  storePersist(core);
}

export function createRuntimeConfigStore(opts) {
  const core = {
    homeDir: opts.homeDir,
    fileConfig: opts.fileConfig,
    pluginConfig: opts.pluginConfig,
    env: opts.env ?? process.env,
    now: opts.now ?? Date.now,
    snapshot: null,
    loadError: null,
    merged: { ...DEFAULT_DNN_VALUES },
    envLocked: false,
    source: "default",
    state: {
      activeRevision: 0,
      pendingRevision: null,
      phase: "idle",
      waitingFor: null,
      lastSwitchError: null,
      previous: null,
      previousRevision: null,
      active: null,
      pending: null,
      envLocked: false,
      source: "default",
      experimental: true,
      docs: opts.docs ?? DEFAULT_DOCS,
    },
  };

  storeSync(core);

  return {
    homeDir: core.homeDir,
    getState() {
      return cloneState(core.state);
    },
    reconcile(input = {}) {
      return storeReconcile(core, input);
    },
    beginSwitch() {
      storeBeginSwitch(core);
    },
    commitActive() {
      storeCommitActive(core);
    },
    failSwitch(code, message) {
      storeFailSwitch(core, code, message);
    },
  };
}
