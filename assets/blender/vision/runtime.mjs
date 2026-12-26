import fs from "node:fs";
import path from "node:path";
import { createRuntimeConfigStore, DEFAULT_DNN_VALUES } from "./runtime-config.mjs";
import { createVisionManager, WORKER_BACKED_OPS } from "./manager.mjs";
import { createVisionDispatch } from "./dispatch.mjs";
import {
  VISION_ASSETS_DIR,
  managedVenvPython,
  readVisionInstallState,
  visionInstallLayout,
  visionRuntimeReady,
} from "./install-info.mjs";

const WORKER_OPS = new Set(WORKER_BACKED_OPS.map((name) => `vision_${name}`));

function unavailableResult(op, homeDir) {
  const layout = visionInstallLayout(homeDir);
  const message = "vision worker runtime 尚未装配：" + layout.python;
  return {
    ok: false,
    op,
    stage: "vision",
    code: "vision_unavailable",
    message,
    error: message,
    root_cause: message,
    fix: `在仓库根目录显式运行 node assets/blender/vision/install.mjs --home ${homeDir} --python <CPython 3.11-3.13 可执行文件> 装配固定版本的 venv、依赖与模型；Gateway 启动和调用时都不会自动下载。`,
    fallback: {
      kind: "unavailable",
      summary: "host-local 视觉 worker 未安装；不要把它当成成功结果。",
    },
    evidence: {
      installed: false,
      home: homeDir,
      python: layout.python,
      venv: layout.venvDir,
    },
    retryable: false,
  };
}

function customWorkerCommand(values, homeDir) {
  if (!values.venv.trim() && !values.python.trim()) return null;
  if (values.venv.trim()) {
    const venv = values.venv.trim();
    if (!path.isAbsolute(venv)) return venv;
    return managedVenvPython(venv);
  }
  const configured = values.python.trim();
  return path.isAbsolute(configured)
    ? configured
    : configured.includes("/") || configured.includes("\\")
      ? path.resolve(homeDir, configured)
      : configured;
}

function workerCommandUnavailable(command) {
  if (!path.isAbsolute(command)) return false;
  try {
    const stat = fs.statSync(command);
    if (!stat.isFile()) return true;
    fs.accessSync(command, fs.constants.X_OK);
    return false;
  } catch {
    return true;
  }
}

export function createVisionRuntime(options = {}) {
  const homeDir = path.resolve(options.homeDir);
  const sharedRoot = options.sharedRoot ?? homeDir;
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now;
  const layout = visionInstallLayout(homeDir, sharedRoot);
  const pluginConfig = options.pluginConfig ?? {
    vision: { model: options.model ?? "yolov5n" },
  };
  const store = createRuntimeConfigStore({
    homeDir,
    env,
    fileConfig: options.fileConfig,
    pluginConfig,
    now,
    docs: [layout.docsFile],
  });
  const manager = createVisionManager({
    homeDir,
    sharedRoot,
    store,
    env,
    now,
  });
  const installStatus = () => readVisionInstallState(homeDir, sharedRoot);
  const cwd =
    typeof options.cwd === "function"
      ? options.cwd
      : () => options.cwd ?? process.cwd();
  const dispatch = createVisionDispatch({
    homeDir,
    sharedRoot,
    store,
    manager,
    installStatus,
    now,
    env,
    cwd,
    docsUrl: options.docsUrl,
  });

  async function op(requestedOp, payload = {}) {
    if (WORKER_OPS.has(requestedOp)) {
      const active = store.getState().active?.values;
      const values = active ?? DEFAULT_DNN_VALUES;
      const custom = customWorkerCommand(values, homeDir);
      const missing = custom
        ? workerCommandUnavailable(custom)
        : !visionRuntimeReady(homeDir, sharedRoot);
      const scriptMissing = !fs.existsSync(
        path.join(VISION_ASSETS_DIR, "worker", "main.py"),
      );
      if (missing || scriptMissing) return unavailableResult(requestedOp, homeDir);
    }
    return dispatch.handle(requestedOp, payload);
  }

  return {
    homeDir,
    sharedRoot,
    store,
    manager,
    dispatch,
    op,
    statusReport: () => op("vision_status"),
    workerStatus: () => manager.status(),
    dnnStatus: () => manager.dnnStatus(),
    reconcile: () => manager.reconcile(),
    installStatus,
    dispose: () => manager.dispose(),
  };
}
