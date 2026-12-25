# Experimental native PowerShell entry

Use PowerShell 7 with Node and pi installed on PATH:

```powershell
pwsh -NoProfile -File .\bin\pi-agent.ps1 work --print "hi"
$env:PIA_DRY_RUN = "1"
pwsh -NoProfile -File .\bin\pi-agent.ps1 work
```

By code inspection, the retained entry was written against the shared Node home generator and optional legacy permission-mode and DeepSeek speech layers. The optional legacy DeepSeek speech implementation was retired by the reference-cli migration ticket. The former permission-mode layer is not part of the target; its pre-existing untracked mode JSON is not mounted. This experimental file was deliberately left untouched, so those optional paths are not available target features. Its remaining shared permission and home behavior is documented as a pre-existing slice. An absent permission extension refuses launch unless permission enforcement is explicitly off. It maps `PIA_CONTEXT_WINDOW`, `PIA_MAX_TOKENS` and `PIA_INPUT` through to the shared home generator. `PIA_DRY_RUN=1` is intended to perform no home/configuration writes and does not contact a model or speech service; this behavior has not been executed here. Dry-run output lists pi arguments as JSON rather than an executable shell command. This is code-inspection documentation, not a claim that Windows behavior has passed runtime tests.

The `.env` parser accepts literal assignments, optional `export`, single/double-quoted values, blank lines and comments. It does not execute shell expressions, expand variables or interpret escapes. Quotes may be followed only by a comment. Unquoted values cannot contain whitespace. Existing `.env` assignments override inherited environment variables. Do not share credentials in reports.

The implementation attempts to use an instructions symlink and falls back to a regular copy when symlink creation fails. It backs up differing regular instruction files before replacement and refuses unmanaged links and directories. No files are intentionally deleted. Run this entry as a child PowerShell process because it changes process environment and working directory. Reparse-point/junction behavior still requires Windows security testing.

Run `node --test test/windows-launcher.test.mjs` for synthetic offline tests. These explicitly skip when `pwsh` is unavailable. PowerShell execution on another OS does not constitute native Windows acceptance. Native Windows TUI, permissions, filesystem behavior and trash integration remain unverified.
