export class DisplayProviderError extends Error {
	constructor(stage, code, message, fix = "", evidence = {}) {
		super(message);
		this.name = "DisplayProviderError";
		this.stage = String(stage || "session");
		this.code = String(code || "display_provider_failed");
		this.fix = String(fix || "");
		this.evidence = evidence && typeof evidence === "object" ? evidence : {};
	}

	view() {
		return {
			ok: false,
			stage: this.stage,
			code: this.code,
			root_cause: this.message,
			fix: this.fix,
			evidence: this.evidence,
		};
	}
}
