#!/usr/bin/env node
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  VISION_ASSETS_DIR,
  VISION_INSTALL_STATE_VERSION,
  probeVisionRuntimeEnvironment,
  visionInstallLayout,
} from "./install-info.mjs";

const LOCK_FILE = path.join(VISION_ASSETS_DIR, "requirements.lock");
const MODEL_FILE = path.join(VISION_ASSETS_DIR, "model-pins.json");
const GPU_GUIDE_FILE = path.join(VISION_ASSETS_DIR, "GPU-DIY.md");
const INSTALLER = "pi-blender-vision/1";
const SUPPORTED_PYTHON = ">=3.11,<3.14";

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function platformTag(platform, arch) {
  if (platform === "darwin") return `darwin-${arch}`;
  if (platform === "linux") return `linux-${arch}`;
  if (platform === "win32") return `win32-${arch}`;
  return `${platform}-${arch}`;
}

function versionTag(version) {
  return `cp${version.major}${version.minor}`;
}

function wheelMatches(file, platformKey, versionTagValue) {
  if (file.kind !== "wheel" || !file.platforms.includes(platformKey)) {
    return false;
  }
  if (file.pythonTag === versionTagValue && file.abiTag === versionTagValue) {
    return true;
  }
  if (file.abiTag !== "abi3" || !/^cp\d+$/.test(file.pythonTag)) {
    return false;
  }
  const major = Number(versionTagValue.slice(2, 3));
  const minor = Number(versionTagValue.slice(3));
  const tagMajor = Number(file.pythonTag.slice(2, 3));
  const tagMinor = Number(file.pythonTag.slice(3));
  return major === tagMajor && minor >= tagMinor;
}

export function selectLockedWheels(lock, version, platformKey) {
  if (!lock || lock.format !== "dsh-vision-lock/1") {
    throw new Error("unsupported vision requirements lock format");
  }
  const tag = versionTag(version);
  return lock.packages.map((pkg) => {
    const file = pkg.files.find((entry) =>
      wheelMatches(entry, platformKey, tag),
    );
    if (!file) {
      throw new Error(
        `no locked wheel for ${pkg.name}==${pkg.version} on ${platformKey} / ${tag}`,
      );
    }
    return {
      name: pkg.name,
      version: pkg.version,
      requirement: pkg.requirement,
      license: pkg.license,
      source: pkg.source,
      filename: file.filename,
      sha256: file.sha256,
      size: file.size,
    };
  });
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = String(result.stderr || result.stdout || "").trim();
    throw new Error(
      `${path.basename(command)} ${args.slice(0, 2).join(" ")} exited ${String(result.status)}: ${detail.slice(-2000)}`,
    );
  }
  return result.stdout;
}

function probePython(command) {
  const script = [
    "import json,platform,sys",
    "print(json.dumps({'executable':sys.executable,'major':sys.version_info[0],'minor':sys.version_info[1],'micro':sys.version_info[2],'implementation':platform.python_implementation(),'machine':platform.machine(),'gilDisabled':not getattr(sys,'_is_gil_enabled',lambda:True)()}))",
  ].join(";");
  const output = run(command, ["-c", script]);
  return JSON.parse(output.trim().split(/\r?\n/).at(-1));
}

function assertSupportedPython(info, platform, arch) {
  if (
    info.gilDisabled === true ||
    info.implementation !== "CPython" ||
    info.major !== 3 ||
    info.minor < 11 ||
    info.minor >= 14
  ) {
    throw new Error(
      `vision worker requires GIL-enabled CPython ${SUPPORTED_PYTHON}; got ${info.implementation} ${info.major}.${info.minor}${info.gilDisabled === true ? " (free-threaded)" : ""}`,
    );
  }
  const expected = arch === "arm64" ? "arm64" : arch === "x64" ? "x86_64" : null;
  const machine = String(info.machine).toLowerCase();
  const actual = machine === "amd64" ? "x86_64" : machine;
  if (expected && platform !== "win32" && actual !== expected) {
    throw new Error(
      `python architecture ${info.machine} does not match ${platform}-${arch}`,
    );
  }
}

function verifyDownload(buffer, expected) {
  if (buffer.length !== expected.size) {
    throw new Error(
      `${expected.filename}: expected ${String(expected.size)} bytes, got ${String(buffer.length)}`,
    );
  }
  const actual = sha256(buffer);
  if (actual !== expected.sha256) {
    throw new Error(
      `${expected.filename}: sha256 mismatch (expected ${expected.sha256}, got ${actual})`,
    );
  }
}

async function fetchBuffer(url, fetchImpl, expected) {
  const response = await fetchImpl(url, {
    redirect: "follow",
    headers: { "user-agent": INSTALLER },
    signal: AbortSignal.timeout(300_000),
  });
  if (!response.ok) {
    throw new Error(`download failed (${String(response.status)}): ${url}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  verifyDownload(buffer, expected);
  return buffer;
}

async function obtainPinnedFile({ url, destination, filename, sha256: expectedHash, size, fetchImpl, log }) {
  const expected = { filename, sha256: expectedHash, size };
  if (fs.existsSync(destination)) {
    const existing = fs.readFileSync(destination);
    try {
      verifyDownload(existing, expected);
      log(`cached ${filename} sha256 ${expectedHash}`);
      return destination;
    } catch {
      log(`existing ${filename} failed pin verification; downloading a verified copy`);
    }
  }
  log(`download ${filename} (${String(size)} bytes)`);
  const buffer = await fetchBuffer(url, fetchImpl, expected);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, buffer, { mode: 0o644 });
  log(`verified ${filename} sha256 ${expectedHash}`);
  return destination;
}

async function resolveWheelUrl(pkg, fetchImpl) {
  const metadataUrl = `https://pypi.org/pypi/${encodeURIComponent(pkg.name)}/${encodeURIComponent(pkg.version)}/json`;
  const response = await fetchImpl(metadataUrl, {
    redirect: "follow",
    headers: { "user-agent": INSTALLER },
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    throw new Error(
      `PyPI metadata failed (${String(response.status)}): ${pkg.name}==${pkg.version}`,
    );
  }
  const metadata = await response.json();
  const entry = Array.isArray(metadata?.urls)
    ? metadata.urls.find((candidate) => candidate?.filename === pkg.filename)
    : null;
  if (!entry || typeof entry.url !== "string") {
    throw new Error(`PyPI metadata has no pinned file ${pkg.filename}`);
  }
  if (
    entry.digests?.sha256 !== pkg.sha256 ||
    Number(entry.size) !== pkg.size
  ) {
    throw new Error(`PyPI metadata disagrees with the pinned lock for ${pkg.filename}`);
  }
  const parsed = new URL(entry.url);
  if (parsed.protocol !== "https:") {
    throw new Error(`refusing non-HTTPS wheel URL for ${pkg.filename}`);
  }
  return entry.url;
}

function ownFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const existing = fs.lstatSync(file, { throwIfNoEntry: false });
  if (existing) {
    if (!existing.isFile() || existing.nlink !== 1) throw new Error(`refusing to use non-private file: ${file}`);
    const current = fs.readFileSync(file);
    const next = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");
    if (current.equals(next)) return;
    throw new Error(`refusing to overwrite modified file: ${file}`);
  }
  fs.writeFileSync(file, data, { mode: 0o644, flag: "wx" });
}

function probeInstalledRuntime(python, env) {
  const probed = probeVisionRuntimeEnvironment(python, env);
  if (!probed) throw new Error("installed vision runtime failed its OpenCV/NumPy import probe");
  return probed;
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp-${randomUUID()}`;
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  fs.renameSync(temporary, file);
}

function readOptional(file) {
  try {
    return fs.readFileSync(file);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

function writeBytesAtomic(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.rollback-${randomUUID()}`;
  fs.writeFileSync(temporary, bytes, { mode: 0o600, flag: "wx" });
  fs.renameSync(temporary, file);
}

function discard(directory, emit) {
  if (!directory || !fs.existsSync(directory)) return;
  const trash = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../bin/trash");
  const result = spawnSync(trash, [directory], { encoding: "utf8", windowsHide: true });
  if (result.error || result.status !== 0) emit(`warning: retired staging path left at ${directory}`);
}

export async function installVisionRuntime(options) {
  const homeDir = options.homeDir;
  const sharedRoot = options.sharedRoot ?? homeDir;
  const layout = visionInstallLayout(homeDir, sharedRoot);
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const now = options.now ?? Date.now;
  const fetchImpl = options.fetchImpl ?? fetch;
  const logPath = options.logFile ?? layout.logFile;
  const emit = options.log ?? ((line) => process.stdout.write(line + "\n"));
  const log = (line) => {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(logPath, `[${new Date(now()).toISOString()}] ${line}\n`);
    emit(line);
  };
  const cacheDir = path.join(layout.sharedVisionDir, "cache");
  const wheelDir = path.join(cacheDir, "wheels");
  const modelCacheDir = path.join(cacheDir, "models");
  const lock = readJson(LOCK_FILE);
  const pins = readJson(MODEL_FILE);
  const model = pins.models.find((entry) => entry.id === "yolov5n");
  if (!model) throw new Error("pinned yolov5n model metadata is missing");
  const pythonInfo = probePython(options.python ?? "python3.11");
  assertSupportedPython(pythonInfo, platform, arch);
  const wheels = selectLockedWheels(
    lock,
    { major: pythonInfo.major, minor: pythonInfo.minor },
    platformTag(platform, arch),
  );
  log(
    `assembling pi-blender vision runtime: python ${String(pythonInfo.major)}.${String(pythonInfo.minor)}.${String(pythonInfo.micro)} (${pythonInfo.executable}), platform ${platformTag(platform, arch)}`,
  );
  const env = { ...process.env, PYTHONNOUSERSITE: "1", PYTHONDONTWRITEBYTECODE: "1" };
  fs.mkdirSync(layout.sharedVisionDir, { recursive: true, mode: 0o700 });
  const stagingDir = path.join(layout.sharedVisionDir, `.install-stage-${randomUUID()}`);
  fs.mkdirSync(stagingDir, { mode: 0o700 });
  const stagedVenvDir = path.join(stagingDir, "venv");
  const stagedModelsDir = path.join(stagingDir, "models");
  const relativePython = path.relative(layout.venvDir, layout.python);
  const stagedPython = path.join(stagedVenvDir, relativePython);
  const requirementsFile = path.join(layout.sharedVisionDir, "install-requirements.lock");
  const requirementsData =
    wheels
      .map((wheel) => `${wheel.requirement} --hash=sha256:${wheel.sha256}`)
      .join("\n") + "\n";
  const modelTarget = path.join(layout.modelsDir, model.filename);
  const labelsName = pins.labels_file;
  const docsData = fs.readFileSync(GPU_GUIDE_FILE);
  let versions;
  let committed = false;
  let preserveFailedStaging = false;
  try {
    log(`venv staging ${stagedVenvDir} for ${layout.venvDir}`);
    run(pythonInfo.executable, ["-m", "venv", stagedVenvDir], {
      env: { ...process.env, PIP_DISABLE_PIP_VERSION_CHECK: "1" },
    });
    if (!fs.existsSync(stagedPython)) {
      throw new Error(`venv creation did not produce ${stagedPython}`);
    }
    for (const wheel of wheels) {
      const url = await resolveWheelUrl(wheel, fetchImpl);
      await obtainPinnedFile({
        url,
        destination: path.join(wheelDir, wheel.filename),
        filename: wheel.filename,
        sha256: wheel.sha256,
        size: wheel.size,
        fetchImpl,
        log,
      });
    }
    const stagedRequirements = path.join(stagingDir, "install-requirements.lock");
    fs.writeFileSync(stagedRequirements, requirementsData, { mode: 0o644, flag: "wx" });
    log("installing verified wheels with pip --no-index --require-hashes into staged venv");
    run(
      stagedPython,
      [
        "-m",
        "pip",
        "install",
        "--no-index",
        "--find-links",
        wheelDir,
        "--only-binary=:all:",
        "--no-deps",
        "--require-hashes",
        "--no-input",
        "--disable-pip-version-check",
        "-r",
        stagedRequirements,
      ],
      { env: { ...process.env, PIP_DISABLE_PIP_VERSION_CHECK: "1", PYTHONNOUSERSITE: "1" } },
    );
    await obtainPinnedFile({
      url: model.url,
      destination: path.join(modelCacheDir, model.filename),
      filename: model.filename,
      sha256: model.sha256,
      size: model.bytes,
      fetchImpl,
      log,
    });
    fs.mkdirSync(stagedModelsDir, { mode: 0o700 });
    const stagedModel = path.join(stagedModelsDir, model.filename);
    fs.copyFileSync(path.join(modelCacheDir, model.filename), stagedModel, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(stagedModel, 0o600);
    if (sha256(fs.readFileSync(stagedModel)) !== model.sha256) {
      throw new Error(`copied model failed pin verification: ${stagedModel}`);
    }
    ownFile(path.join(stagedModelsDir, labelsName), pins.labels.join("\n") + "\n");
    ownFile(path.join(stagedModelsDir, "models.yml"), pins.models_yml);
    ownFile(path.join(stagedModelsDir, "GPU-DIY.md"), docsData);
    versions = probeInstalledRuntime(stagedPython, env);
    const finalModel = fs.lstatSync(modelTarget, { throwIfNoEntry: false });
    if (finalModel) {
      if (!finalModel.isFile() || finalModel.nlink !== 1 || sha256(fs.readFileSync(modelTarget)) !== model.sha256) {
        throw new Error(`refusing to overwrite modified model: ${modelTarget}`);
      }
    }
    const managedFiles = [
      [path.join(stagedModelsDir, model.filename), modelTarget],
      [path.join(stagedModelsDir, labelsName), path.join(layout.modelsDir, labelsName)],
      [path.join(stagedModelsDir, "models.yml"), layout.modelsYml],
      [path.join(stagedModelsDir, "GPU-DIY.md"), layout.docsFile],
    ];
    for (const [staged, final] of managedFiles.slice(1)) {
      const existing = fs.lstatSync(final, { throwIfNoEntry: false });
      if (!existing) continue;
      if (!existing.isFile() || existing.nlink !== 1 || !fs.readFileSync(final).equals(fs.readFileSync(staged))) {
        throw new Error(`refusing to overwrite modified file: ${final}`);
      }
    }
    const backupVenv = path.join(layout.sharedVisionDir, `.venv-previous-${randomUUID()}`);
    let movedOld = false;
    let movedNew = false;
    const installed = [];
    const backedUp = [];
    const previousRequirements = readOptional(requirementsFile);
    const previousState = readOptional(layout.stateFile);
    let touchedRequirements = false;
    let touchedState = false;
    try {
      if (fs.existsSync(layout.venvDir)) {
        fs.renameSync(layout.venvDir, backupVenv);
        movedOld = true;
      }
      fs.renameSync(stagedVenvDir, layout.venvDir);
      movedNew = true;
      fs.mkdirSync(layout.modelsDir, { recursive: true });
      for (const [index, [staged, final]] of managedFiles.entries()) {
        if (index === 0 && fs.existsSync(final)) continue;
        if (fs.existsSync(final)) {
          const backupDir = path.join(stagingDir, "previous-outputs");
          fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
          const backup = path.join(backupDir, String(index));
          fs.renameSync(final, backup);
          backedUp.push([backup, final]);
        }
        fs.renameSync(staged, final);
        installed.push(final);
      }
      writeBytesAtomic(requirementsFile, Buffer.from(requirementsData, "utf8"));
      touchedRequirements = true;
      const state = {
        version: VISION_INSTALL_STATE_VERSION,
        status: "ready",
        source: "managed",
        home: homeDir,
        venv: layout.venvDir,
        python: layout.python,
        pythonVersion: `${String(pythonInfo.major)}.${String(pythonInfo.minor)}.${String(pythonInfo.micro)}`,
        backend: "opencv",
        device: "cpu",
        hashPolicy: "require-hashes",
        hashVerified: true,
        env: { source: "managed", venv: layout.venvDir, python: layout.python, ...versions },
        models: {
          dir: layout.modelsDir,
          modelsYml: layout.modelsYml,
          configured: "yolov5n",
          available: ["yolov5n"],
          availableCount: 1,
          modelSha256: model.sha256,
        },
        docs: { localPath: layout.docsFile },
        licenses: [
          ...wheels.map((wheel) => ({
            name: wheel.name,
            version: wheel.version,
            license: wheel.license,
            source: wheel.source,
            sha256: wheel.sha256,
          })),
          {
            name: model.id,
            version: "yolov5 v7.0 ONNX",
            license: model.license,
            source: model.url,
            sha256: model.sha256,
          },
          {
            name: "dsh-blender-plugin runtime/vision/worker",
            version: "3.1.0-alpha.2",
            license: "BSD-3-Clause",
            source: "https://github.com/sixtysevenlf/dsh-blender-plugin",
            revision: "b56b892bdcc28e8e8798a30e985b9ecf8329ba6d",
          },
        ],
        logPath: layout.logFile,
        updatedAt: new Date(now()).toISOString(),
      };
      writeJsonAtomic(layout.stateFile, state);
      touchedState = true;
      committed = true;
      log(`vision runtime ready: cv2 ${versions.cv2}, numpy ${versions.numpy}, model yolov5n verified`);
      if (movedOld) discard(backupVenv, (line) => log(line));
      return state;
    } catch (error) {
      const rollbackErrors = [];
      const rollback = (action) => {
        try {
          action();
        } catch (rollbackError) {
          rollbackErrors.push(rollbackError instanceof Error ? rollbackError.message : String(rollbackError));
        }
      };
      for (const final of installed.reverse()) {
        rollback(() => {
          if (fs.existsSync(final)) fs.renameSync(final, path.join(stagingDir, "rollback-" + path.basename(final)));
        });
      }
      for (const [backup, final] of backedUp.reverse()) {
        rollback(() => {
          if (fs.existsSync(backup) && !fs.existsSync(final)) fs.renameSync(backup, final);
        });
      }
      if (touchedRequirements) {
        rollback(() => {
          if (previousRequirements === null) fs.renameSync(requirementsFile, path.join(stagingDir, "rolled-back-requirements.lock"));
          else writeBytesAtomic(requirementsFile, previousRequirements);
        });
      }
      if (touchedState) {
        rollback(() => {
          if (previousState === null) fs.renameSync(layout.stateFile, path.join(stagingDir, "rolled-back-state.json"));
          else writeBytesAtomic(layout.stateFile, previousState);
        });
      }
      if (movedNew) {
        rollback(() => {
          fs.renameSync(layout.venvDir, stagedVenvDir);
        });
      }
      if (movedOld) {
        rollback(() => {
          fs.renameSync(backupVenv, layout.venvDir);
        });
      }
      if (rollbackErrors.length > 0) {
        preserveFailedStaging = true;
        throw new AggregateError(
          [error, ...rollbackErrors.map((message) => new Error(message))],
          `vision install failed and rollback was incomplete; preserved staging ${stagingDir}: ${rollbackErrors.join("; ")}`,
        );
      }
      throw error;
    }
  } finally {
    if (!committed && preserveFailedStaging) {
      log(`preserving incomplete vision rollback staging: ${stagingDir}`);
    } else if (!committed) {
      if (fs.existsSync(stagingDir)) discard(stagingDir, (line) => emit(line));
    } else if (fs.existsSync(stagingDir)) {
      discard(stagingDir, (line) => emit(line));
    }
  }
}

function parseArgs(argv) {
  const parsed = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      parsed.help = true;
      continue;
    }
    if (arg === "--home" || arg === "--python") {
      const value = argv[index + 1];
      if (!value) throw new Error(`${arg} requires a value`);
      parsed[arg === "--home" ? "homeDir" : "python"] = value;
      index += 1;
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  return parsed;
}

const HELP = [
  "Usage: node assets/blender/vision/install.mjs --home <pi-blender state directory> [--python <GIL-enabled CPython 3.11-3.13>]",
  "",
  "Explicitly assembles the managed venv, hash-pinned OpenCV/NumPy wheels, and pinned yolov5n ONNX model.",
  "It never runs from Gateway startup or a vision op. Network access is needed only while this command runs.",
].join("\n");

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(HELP + "\n");
    return;
  }
  if (!args.homeDir) throw new Error(`--home is required\n${HELP}`);
  const resolvedHome = path.resolve(args.homeDir);
  if (path.basename(resolvedHome) !== "blender" || path.basename(path.dirname(resolvedHome)) !== "pi-blender") {
    throw new Error(`--home must be a pi-blender scope (got ${resolvedHome})`);
  }
  const state = await installVisionRuntime({
    homeDir: resolvedHome,
    python: args.python,
  });
  process.stdout.write(`installed ${state.models.available.join(",")} for ${path.dirname(state.home)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stderr.write(`vision install failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
