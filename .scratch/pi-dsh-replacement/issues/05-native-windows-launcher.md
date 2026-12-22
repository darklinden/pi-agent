# Native Windows launcher acceptance

Type: task
Status: needs-info
Blocked by: 01

## Scope

Exercise `bin/pi-agent.ps1` in native PowerShell and verify route, home, extension mounting and failure behavior.

## Acceptance

Record native Windows evidence separately; skipped PowerShell tests remain unverified.

## Current evidence

The current host is macOS and has no native Windows runtime. The PowerShell test suite was run inside `mcr.microsoft.com/powershell:7.4-debian-12` with Node 18 installed in the disposable container: 5 passed, 0 skipped. This verifies script parsing and fixture behavior under PowerShell 7 on Linux only; it is not native Windows acceptance. The normal macOS run still skips these tests because `pwsh` is unavailable.

## Next step

Run the tests on a native Windows host with PowerShell 7, then record route/home preparation, argument boundaries, failure behavior, filesystem links and native trash behavior independently from WSL2. Native Windows remains `not yet verified` until then.
