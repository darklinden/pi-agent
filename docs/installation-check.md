# Installation presence check

Run from a checkout with Node installed:

```sh
node bin/pi-agent-check.mjs
node bin/pi-agent-check.mjs --json
```

The check only examines executable and component file presence. It never reads `.env`, executes a candidate binary, downloads dependencies, changes a home, or updates configuration. It reports missing required components with exit code 1; bad arguments use exit code 2. It checks the PowerShell session entry as required on native Windows. The current diagnostic does not check whether the DeepSeek speech extension exists.

The optional permission mode entry point may be absent without failing the core presence check. This does not verify the mode layer's runtime dependencies. A successful check is not proof of compatible versions, working credentials, OS isolation, platform acceptance, or complete DSH capability coverage.

The Node command is a diagnostic entry point, not a session launcher. `bin/pi-agent.ps1` provides an experimental native PowerShell session entry. Native Windows runtime acceptance is still pending; macOS, Linux, WSL2 and native Windows runtime acceptance remain separate matrix entries.
