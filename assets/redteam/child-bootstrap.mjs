import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

const [command, ...commandArgs] = process.argv.slice(2);
if (!command) {
	process.stderr.write("redteam child bootstrap requires a command\n");
	process.exit(2);
}

const ledgerRecord = process.env.REDTEAM_LEDGER_RECORD;
const agentDir = process.env.PI_CODING_AGENT_DIR;
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

function registerChild(record) {
	const db = new DatabaseSync(join(agentDir, "redteam", "orchestration.db"));
	try {
		db.exec("PRAGMA busy_timeout=1000; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;");
		db.exec("BEGIN IMMEDIATE");
		try {
			const result = db.prepare("UPDATE active_children SET child_pid = ? WHERE internal_id = ?").run(process.pid, record.internalId);
			db.exec("COMMIT");
			return result.changes;
		} catch (error) {
			try {
				db.exec("ROLLBACK");
			} catch {
			}
			throw error;
		}
	} finally {
		db.close();
	}
}

async function selfRegister() {
	if (!ledgerRecord) return true;
	if (!agentDir) return false;
	let record;
	try {
		record = JSON.parse(ledgerRecord);
	} catch {
		return false;
	}
	if (!record || typeof record.internalId !== "string" || record.internalId === "") return false;
	for (let attempt = 0; attempt < 8; attempt += 1) {
		try {
			if (registerChild(record) > 0) return true;
			return false;
		} catch {
			await sleep(100);
		}
	}
	return false;
}

let child = null;
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
	process.on(signal, () => {
		if (child && child.exitCode === null && child.signalCode === null) {
			try {
				child.kill(signal);
			} catch {
			}
		}
	});
}

const registered = await selfRegister();
if (!registered) {
	process.stderr.write("redteam child registration failed; pi was not started\n");
	process.exit(70);
}
child = spawn(command, commandArgs, { stdio: "inherit", env: process.env });
child.on("error", (error) => {
	process.stderr.write("redteam child bootstrap could not launch pi: " + (error?.message || String(error)) + "\n");
	process.exit(127);
});
child.on("exit", (code, signal) => {
	if (signal) {
		process.removeAllListeners(signal);
		try {
			process.kill(process.pid, signal);
			return;
		} catch {
		}
	}
	process.exit(code ?? 1);
});
