import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { assertNoLinkedDescendants } from "./path-boundary.mjs";

const MAX_SKILL_BYTES = 512 * 1024;
const MAX_ENV_BYTES = 256 * 1024;

function readPrivateText(root, file, maxBytes) {
	const checked = assertNoLinkedDescendants(root, file);
	let stat;
	try {
		stat = lstatSync(checked);
	} catch (error) {
		if (error?.code === "ENOENT") return null;
		throw error;
	}
	if (stat.isSymbolicLink() || !stat.isFile() || stat.size > maxBytes) throw new Error("unsafe redteam skill file: " + checked);
	return readFileSync(checked, "utf8");
}

function parseEnvText(text) {
	const out = {};
	for (const raw of String(text || "").split(/\r?\n/)) {
		const line = raw.trim();
		if (line === "" || line.startsWith("#")) continue;
		const match = /^(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/.exec(line);
		if (!match) continue;
		let value = match[2].trim();
		if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
		out[match[1]] = value;
	}
	return out;
}

function readEnvFile(root) {
	const file = join(root, ".env");
	try {
		const text = readPrivateText(root, file, MAX_ENV_BYTES);
		return { path: file, exists: text !== null, env: text === null ? {} : parseEnvText(text) };
	} catch {
		return { path: file, exists: existsSync(file), env: {} };
	}
}

function skillDescription(content, fallback) {
	const match = /^description:\s*(.+)$/m.exec(content) || /^#\s+(.+)$/m.exec(content);
	return match ? match[1].trim().replace(/^['"]|['"]$/g, "") : fallback;
}

function loadSkills(root, skillRoot) {
	let rootStat;
	try {
		rootStat = lstatSync(skillRoot);
	} catch (error) {
		if (error?.code === "ENOENT") return [];
		throw error;
	}
	if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw new Error("redteam skill root must be a real directory: " + skillRoot);
	assertNoLinkedDescendants(root, skillRoot);
	const skills = [];
	for (const entry of readdirSync(skillRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
		let file;
		let name;
		if (entry.isDirectory()) {
			file = join(skillRoot, entry.name, "SKILL.md");
			name = entry.name;
		} else if (entry.isFile() && entry.name.endsWith(".md") && entry.name !== "SKILL.md") {
			file = join(skillRoot, entry.name);
			name = entry.name.slice(0, -3);
		} else {
			continue;
		}
		const content = readPrivateText(root, file, MAX_SKILL_BYTES);
		if (content === null) {
			skills.push({ name, title: name, path: file, content: "", readable: false });
			continue;
		}
		skills.push({ name, title: skillDescription(content, name), path: file, content, readable: true });
	}
	return skills;
}

export function requiredEnvOf(content) {
	const names = new Set();
	const body = String(content || "");
	for (const match of body.matchAll(/process\.env\.([A-Z][A-Z0-9_]{2,})/g)) names.add(match[1]);
	for (const match of body.matchAll(/os\.environ(?:\.get)?[\[(]\s*["']([A-Z][A-Z0-9_]{2,})["']\s*(,)?/g)) {
		if (match[2] === undefined) names.add(match[1]);
	}
	for (const match of body.matchAll(/\$\{([A-Z][A-Z0-9_]{2,}):\?/g)) names.add(match[1]);
	return [...names];
}

function pathCompatibility(raw, platform, arch) {
	const base = String(raw).replace(/\\/g, "/").split("/").pop() || "";
	if (/\.(md|txt|json|ya?ml|csv)$/i.test(base)) return { compatible: false, ignored: true };
	const token = (name) => new RegExp("(?:^|[._-])(?:" + name + ")(?:[._-]|$)", "i").test(base);
	if (platform === "win32" && /\.(sh|bash)$/i.test(base)) return { compatible: false, reason: "Windows 不直接执行 .sh/.bash 脚本" };
	if (platform === "win32" && /\/\.local\//.test(String(raw).replace(/\\/g, "/"))) return { compatible: false, reason: "Windows 的 .local 路径布局不适用" };
	const isWinName = /\.exe$/i.test(base) || token("windows|win32|win64");
	const isDarwin = token("darwin|macos");
	const isLinux = token("linux");
	const isArm = token("arm64|aarch64");
	const isAmd = token("amd64|x64|x86_64");
	if (platform === "win32" && (isLinux || isDarwin)) return { compatible: false, reason: "路径是 Linux/macOS 工具名，当前平台为 win32" };
	if (platform === "darwin" && (isWinName || isLinux)) return { compatible: false, reason: "路径是 " + (isWinName ? "Windows" : "Linux") + " 工具名，当前平台为 darwin" };
	if (platform !== "win32" && platform !== "darwin" && (isWinName || isDarwin)) return { compatible: false, reason: "路径是 Windows/macOS 工具名，当前平台为 " + platform };
	if (isArm && arch !== "arm64") return { compatible: false, reason: "路径是 arm64/aarch64 架构，当前架构为 " + arch };
	if (isAmd && arch !== "x64") return { compatible: false, reason: "路径是 amd64/x64 架构，当前架构为 " + arch };
	return { compatible: true };
}

function expandSkillPath(raw, root, env) {
	let out = String(raw).trim();
	for (const key of ["REDTEAM_HOME", "PI_AGENT_DIR"]) {
		const value = key === "REDTEAM_HOME" && !env[key] ? root : env[key];
		if (!value) continue;
		out = out.replaceAll("${" + key + "}", value).replaceAll("$" + key, value);
	}
	if (out.startsWith("~/")) {
		if (!env.HOME) return out;
		out = join(env.HOME, out.slice(2));
	}
	return out;
}

export function referencedPathsOf(content, options = {}) {
	const root = options.root || "";
	const env = { ...(options.env || process.env), ...(root && !options.env?.REDTEAM_HOME ? { REDTEAM_HOME: root } : {}) };
	const platform = options.platform || process.platform;
	const arch = options.arch || process.arch;
	const out = new Map();
	for (const match of String(content || "").matchAll(/(?:~|\$REDTEAM_HOME|\$\{REDTEAM_HOME\}|\$PI_AGENT_DIR|\$\{PI_AGENT_DIR\}|\/home\/[^\s"'`,)]+?)\/[\w./\u4e00-\u9fa5-]+/g)) {
		const raw = match[0].replace(/[，。；、：)）\]]+$/, "");
		if (!/\/(toolkit|bin|local)\//.test(raw)) continue;
		if (/[<>{}*|]/.test(raw)) continue;
		const compatibility = pathCompatibility(raw, platform, arch);
		if (compatibility.ignored) continue;
		out.set(raw, compatibility);
	}
	return [...out.entries()].map(([raw, compatibility]) => ({ raw, expanded: expandSkillPath(raw, root, env), ...compatibility }));
}

function fixFor(issue, root) {
	if (issue.kind === "env-missing") return "由用户在启动 pi 的环境中设置 " + issue.env + "（可写入 " + join(root, ".env") + "，权限 600），然后重启 pi；不要把值发到对话里。";
	if (issue.kind === "path-missing") return "由用户安装或配置本机工具，或用等价的已安装工具替代；pi 不会自动下载或安装软件。";
	if (issue.kind === "platform-mismatch") return "由用户安装当前平台与架构对应的本机工具，或改用兼容的替代工具；不要尝试直接执行其他平台的二进制。";
	if (issue.kind === "placeholder") return "由用户在环境中配置 REDTEAM_VPS_HOST 等真实地址；未配置前不要执行依赖外部基础设施的步骤。";
	if (issue.kind === "content-missing") return "由用户重新安装该红队技能目录；不要从不可信来源自动拉取并执行。";
	return "由用户检查该技能的安装来源与完整性。";
}

export function checkSkill(skill, options = {}) {
	const root = options.root;
	const env = options.env || {};
	const issues = [];
	if (!skill.readable || skill.content.trim() === "") issues.push({ kind: "content-missing", detail: "技能正文缺失或为空：" + skill.path });
	const envNames = requiredEnvOf(skill.content);
	const missingEnv = envNames.filter((name) => !String(env[name] || "").trim());
	for (const name of missingEnv) issues.push({ kind: "env-missing", env: name, detail: "缺环境变量 " + name });
	const paths = referencedPathsOf(skill.content, { root, env, platform: options.platform, arch: options.arch });
	const incompatiblePaths = paths.filter((item) => item.compatible === false);
	const missingPaths = paths.filter((item) => item.compatible !== false && !existsSync(item.expanded));
	if (missingPaths.length > 0) {
		issues.push({ kind: "path-missing", paths: missingPaths.map((item) => item.raw), detail: "引用的本机路径不存在：" + missingPaths.slice(0, 6).map((item) => item.raw).join("、") });
	}
	if (incompatiblePaths.length > 0) {
		issues.push({
			kind: "platform-mismatch",
			paths: incompatiblePaths.map((item) => item.raw),
			detail: "引用的工具路径与当前平台/架构（" + (options.platform || process.platform) + "/" + (options.arch || process.arch) + "）不匹配：" + incompatiblePaths.slice(0, 6).map((item) => item.raw + "（" + item.reason + "）").join("、"),
		});
	}
	const vpsConfigured = String(env.REDTEAM_VPS_HOST || "").trim() !== "";
	const placeholders = [];
	if (!vpsConfigured) {
		if (skill.content.includes("<你的VPS_IP>") || skill.content.includes("<VPS_IP>")) placeholders.push("VPS 地址");
		if (skill.content.includes("<你的VPS_主机名>") || skill.content.includes("<VPS 主机名>")) placeholders.push("VPS 主机名");
	}
	for (const name of placeholders) issues.push({ kind: "placeholder", placeholder: name, detail: name + "还是占位符，外部基础设施尚未配置" });
	const needsUser = [...missingEnv.map((name) => "环境变量 " + name), ...placeholders.map((name) => name + "（REDTEAM_VPS_HOST）"), ...incompatiblePaths.map((item) => "适配当前平台/架构的工具替代：" + item.raw)];
	const status = !skill.readable || skill.content.trim() === "" ? "unknown" : issues.length === 0 ? "available" : "broken";
	return {
		name: skill.name,
		title: skill.title,
		status,
		issues: issues.map((issue) => ({ ...issue, fix: fixFor(issue, root) })),
		problems: issues.map((issue) => issue.detail),
		needs_user: needsUser,
		checked: { file: skill.path, env: envNames, missing_env: missingEnv, paths: paths.filter((item) => item.compatible !== false).map((item) => item.raw), missing_paths: missingPaths.map((item) => item.raw), incompatible_paths: incompatiblePaths.map((item) => ({ raw: item.raw, reason: item.reason })) },
	};
}

function splitList(value) {
	return String(value || "").split(/[,，\s]+/).map((item) => item.trim()).filter(Boolean);
}

export function runRedteamPreflight(options) {
	const store = options.store;
	const root = store.root;
	const skillRoot = options.skillRoot || join(root, "skills");
	const fileEnv = readEnvFile(root);
	const env = { ...fileEnv.env, ...(options.env || process.env) };
	const platform = options.platform || process.platform;
	const arch = options.arch || process.arch;
	const skills = options.skills || loadSkills(root, skillRoot);
	const checked = skills.map((skill) => checkSkill(skill, { root, env, platform, arch }));
	const only = splitList(options.include);
	const unknownIncludes = only.filter((name) => !skills.some((skill) => skill.name === name));
	const selected = only.length === 0 ? checked : checked.filter((skill) => only.includes(skill.name));
	const summaries = selected.map((item) => ({
		name: item.name,
		status: item.status,
		problems: item.problems,
		needs_user: item.needs_user,
		fixes: item.issues.map((issue) => issue.fix).filter(Boolean),
		fix_note: "修复步骤由用户执行；不要由智能体自动下载、安装或执行外部脚本。",
	}));
	const broken = summaries.filter((item) => item.status === "broken");
	const available = summaries.filter((item) => item.status === "available").map((item) => item.name);
	const unknown = summaries.filter((item) => item.status === "unknown").map((item) => item.name);
	const allBroken = checked.filter((item) => item.status === "broken");
	const allAvailable = checked.filter((item) => item.status === "available");
	const markerFile = join(root, ".setup-complete");
	const setupScript = join(root, "setup.sh");
	const toolkit = join(root, "toolkit");
	const markerExists = existsSync(markerFile);
	const setupExists = existsSync(setupScript);
	let toolkitEntries = [];
	try {
		if (lstatSync(toolkit).isDirectory()) toolkitEntries = readdirSync(toolkit).sort().slice(0, 100);
	} catch {
		toolkitEntries = [];
	}
	const missing = [];
	if (skills.length === 0 || !existsSync(skillRoot)) missing.push("尚未安装红队技能目录：" + skillRoot);
	for (const item of checked) {
		for (const name of item.needs_user) if (!missing.includes(name)) missing.push(name);
	}
	for (const item of checked) {
		for (const path of item.checked.missing_paths) {
			const text = "缺少本机工具路径：" + path;
			if (!missing.includes(text)) missing.push(text);
		}
		for (const path of item.checked.incompatible_paths) {
			const text = "工具与当前平台/架构不匹配：" + path.raw + "（" + path.reason + "）";
			if (!missing.includes(text)) missing.push(text);
		}
	}
	const needsUser = [...new Set(broken.flatMap((item) => item.needs_user))];
	const onboarding = {
		complete: markerExists && missing.length === 0 && allBroken.length === 0 && skills.length > 0,
		first_run: !markerExists,
		marker: { path: markerFile, exists: markerExists },
		setup_script: { path: setupScript, exists: setupExists },
		configured: {
			fofa_key: String(env.FOFA_KEY || "").trim() === "" ? "missing" : "configured",
			vps_host: String(env.REDTEAM_VPS_HOST || "").trim() === "" ? "missing" : "configured",
			vps_key: String(env.REDTEAM_VPS_KEY || "").trim() === "" ? "missing" : "configured",
			env_file: { path: fileEnv.path, exists: fileEnv.exists, keys: Object.keys(fileEnv.env).sort() },
		},
		missing,
	};
	const ok = skills.length > 0 && selected.length > 0 && broken.length === 0 && unknown.length === 0;
	const next = skills.length === 0
		? "尚未安装红队技能。把 onboarding.missing 如实告诉用户；不要声称技能可用，也不要自行下载。"
		: ok
			? (onboarding.complete ? "全部可用，可以开工。" : "点名的技能已通过检查；仍需处理 onboarding.missing 中的全局缺口，缺资源时向用户说明并降级。")
			: "把 broken 与 onboarding.missing 一次性告诉用户；缺 key、工具或 VPS 时不要假装能跑，说明降级方案或等待用户补齐。";
	return {
		ok,
		include: only.length > 0 ? { requested: only, unknown: unknownIncludes, note: "ok 只覆盖点名的技能；onboarding.missing 仍是全局参考。" } : undefined,
		all_checked: { registry_total: skills.length, checked: checked.length, broken: allBroken.length, available: allAvailable.length },
		onboarding,
		platform: { platform, arch },
		summary: { total: selected.length, available: available.length, broken: broken.length, unknown: unknown.length },
		checked: selected.length,
		available,
		broken,
		unknown,
		toolkit: { dir: toolkit, exists: existsSync(toolkit), entries: toolkitEntries, hint: "红队工具由用户在自己的 home 中安装；pi 不会自动下载。" },
		skills_root: skillRoot,
		skills_root_hint: "这里只检查 <pi-home>/redteam/skills 中的红队技能，不读取外部 DSH 目录。",
		next,
		needs_user_flat: needsUser,
		wanted_count: only.length > 0 ? skills.filter((skill) => only.includes(skill.name)).length : skills.length,
	};
}
