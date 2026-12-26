export function createVirtualGuiPermission(defaultAllowed = false, now = Date.now) {
	let allowed = defaultAllowed === true;
	let source = "default";
	let updatedAt = null;
	const view = () => ({ allowed, source, updatedAt });
	return {
		allowed: () => allowed,
		view,
		set(next) {
			allowed = next === true;
			source = "runtime";
			updatedAt = now();
			return view();
		},
		reset(next = defaultAllowed) {
			allowed = next === true;
			source = "default";
			updatedAt = null;
			return view();
		},
	};
}
