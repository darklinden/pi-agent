$PiArgs = @($args)

$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$EnvFile = Join-Path $Root ".env"
$OriginalDirectory = Get-Location
$KnownPiCommands = @("install", "remove", "uninstall", "update", "list", "config", "auth", "mcp", "-h", "--help", "-v", "--version")

function Stop-Agent([string]$Message) {
    [Console]::Error.WriteLine("pi-agent: $Message")
    exit 1
}

if (Test-Path -LiteralPath $EnvFile -PathType Leaf) {
    foreach ($Line in [System.IO.File]::ReadAllLines($EnvFile)) {
        $Trimmed = $Line.Trim()
        if (-not $Trimmed -or $Trimmed.StartsWith("#")) { continue }
        if ($Trimmed.StartsWith("export ")) { $Trimmed = $Trimmed.Substring(7).Trim() }
        $Separator = $Trimmed.IndexOf("=")
        if ($Separator -lt 1) { Stop-Agent "invalid .env line; expected NAME=value" }
        $Name = $Trimmed.Substring(0, $Separator).Trim()
        $Value = $Trimmed.Substring($Separator + 1).Trim()
        if ($Name -notmatch '^[A-Za-z_][A-Za-z0-9_]*$') { Stop-Agent "invalid .env variable name" }
        if ($Value.StartsWith('"') -or $Value.StartsWith("'")) {
            $Quote = $Value.Substring(0, 1)
            $End = $Value.IndexOf($Quote, 1)
            if ($End -lt 1) { Stop-Agent "unterminated quoted .env value" }
            $Suffix = $Value.Substring($End + 1).Trim()
            if ($Suffix -and -not $Suffix.StartsWith("#")) { Stop-Agent "unsupported .env syntax after quoted value" }
            $Value = $Value.Substring(1, $End - 1)
        } else {
            $Value = ($Value -replace '(^|\s+)#.*$', '').Trim()
            if ($Value -match '\s') { Stop-Agent "unquoted .env values cannot contain whitespace" }
        }
        [Environment]::SetEnvironmentVariable($Name, $Value, "Process")
    }
}

$Pi = Get-Command pi -ErrorAction SilentlyContinue
if (-not $Pi) { Stop-Agent "pi is not on PATH. Install @earendil-works/pi-coding-agent first." }
$env:PI_AGENT_ROOT = $Root
foreach ($Argument in $PiArgs) {
    if ($Argument -eq "--agent-dir" -or $Argument.StartsWith("--agent-dir=")) { Stop-Agent "--agent-dir is owned by this launcher; select a home by name." }
}
$DryRun = -not [string]::IsNullOrEmpty($env:PIA_DRY_RUN)
if ($env:PIA_WORKSPACE) { Set-Location -LiteralPath $env:PIA_WORKSPACE }

$HomeRoot = if ($env:PIA_HOME_ROOT) { $env:PIA_HOME_ROOT } else { Join-Path $Root "pi-home" }
$DefaultName = if ($env:PIA_HOME_NAME) { $env:PIA_HOME_NAME } else { "pi-agent" }
if ($DefaultName -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') { Stop-Agent "invalid PIA_HOME_NAME" }

if ($PiArgs.Count -gt 0 -and $KnownPiCommands -contains $PiArgs[0]) {
    $AgentDir = Join-Path $HomeRoot $DefaultName
    $env:PI_CODING_AGENT_DIR = $AgentDir
    if ($DryRun) {
        Write-Output (ConvertTo-Json -Compress -InputObject (@("--agent-dir", $AgentDir) + $PiArgs))
        exit 0
    }
    [void](New-Item -ItemType Directory -Path $AgentDir -Force)
    & $Pi.Source --agent-dir $AgentDir @PiArgs
    exit $LASTEXITCODE
}

if ($PiArgs.Count -gt 0 -and $PiArgs[0] -notlike "-*") {
    $HomeName = $PiArgs[0]
    $PiArgs = @($PiArgs | Select-Object -Skip 1)
} else {
    $HomeName = $DefaultName
}
if ($HomeName -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') { Stop-Agent "invalid home name" }
$AgentDir = Join-Path $HomeRoot $HomeName
$env:PI_CODING_AGENT_DIR = $AgentDir

$Workspace = if ($env:PIA_WORKSPACE) { $env:PIA_WORKSPACE } else { $OriginalDirectory.Path }
if (-not (Test-Path -LiteralPath $Workspace -PathType Container)) { Stop-Agent "cannot enter PIA_WORKSPACE: $Workspace" }
Set-Location -LiteralPath $Workspace

foreach ($Name in @("PIA_BASE_URL", "PIA_AUTH_TOKEN", "PIA_MODEL")) {
    if (-not [Environment]::GetEnvironmentVariable($Name, "Process")) { Stop-Agent "$Name is not set. Set it in $EnvFile." }
}
if ($PiArgs -contains "--agent-dir") { Stop-Agent "--agent-dir is owned by this launcher; select a home by name." }

$Protocol = if ($env:PIA_PROTOCOL) { $env:PIA_PROTOCOL } else { "anthropic-messages" }
if ($Protocol -notin @("anthropic-messages", "openai-completions", "openai-responses")) { Stop-Agent "unsupported PIA_PROTOCOL" }
$BaseUrl = $env:PIA_BASE_URL.TrimEnd("/")
if ($Protocol -eq "anthropic-messages") {
    if ($BaseUrl.EndsWith("/v1")) { $BaseUrl = $BaseUrl.Substring(0, $BaseUrl.Length - 3) }
} elseif (-not $BaseUrl.EndsWith("/v1")) {
    $BaseUrl = "$BaseUrl/v1"
}

$PrepareEnv = @{
    PIA_AGENT_DIR = $AgentDir
    PIA_BACKUP_DIR = Join-Path $Root "backups"
    PIA_BASE_URL = $BaseUrl
    PIA_PROTOCOL = $Protocol
    PIA_MODEL = $env:PIA_MODEL
    PIA_CONTEXT_WINDOW = if ($env:PIA_CONTEXT_WINDOW) { $env:PIA_CONTEXT_WINDOW } else { "1048576" }
    PIA_MAX_TOKENS = $env:PIA_MAX_TOKENS
    PIA_INPUT = if ($env:PIA_INPUT) { $env:PIA_INPUT } else { "text,image" }
    PIA_PROJECT_TRUST = if ($env:PIA_PROJECT_TRUST) { $env:PIA_PROJECT_TRUST } else { "never" }
    PIA_TAVILY = if ($env:PIA_TAVILY) { $env:PIA_TAVILY } else { "on" }
    PIA_THINKING_CYCLE_KEY = if ($env:PIA_PERMISSION_MODES -eq "off") { "" } elseif ($env:PIA_THINKING_CYCLE_KEY) { $env:PIA_THINKING_CYCLE_KEY } else { "alt+t" }
    TAVILY_API_KEY = $env:TAVILY_API_KEY
}

$Node = Get-Command node -ErrorAction SilentlyContinue
if (-not $Node) { Stop-Agent "node is not on PATH." }

$TuiMode = if ($env:PIA_TUI_MODE) { $env:PIA_TUI_MODE } else { "regular" }
if ($TuiMode -notin @("regular", "fullscreen")) { Stop-Agent "unsupported PIA_TUI_MODE" }
if ($PrepareEnv.PIA_PROJECT_TRUST -notin @("never", "ask", "always")) { Stop-Agent "unsupported PIA_PROJECT_TRUST" }
foreach ($NumericName in @("PIA_CONTEXT_WINDOW", "PIA_MAX_TOKENS")) {
    $NumericValue = if ($NumericName -eq "PIA_CONTEXT_WINDOW") { $PrepareEnv.PIA_CONTEXT_WINDOW } else { $PrepareEnv.PIA_MAX_TOKENS }
    if ($NumericValue -and ($NumericValue -notmatch '^[0-9]+$' -or [double]$NumericValue -le 0 -or [double]$NumericValue -gt 9007199254740991)) { Stop-Agent "$NumericName must be a positive safe integer" }
}
if ($PrepareEnv.PIA_INPUT -split "," | Where-Object { $_.Trim() -notin @("text", "image") }) { Stop-Agent "PIA_INPUT supports only text and image" }

$PermissionArgs = @()
$PermissionMode = if ($env:PIA_PERMISSION) { $env:PIA_PERMISSION } else { "on" }
$Rules = if ($env:PIA_PERMISSION_RULES) { $env:PIA_PERMISSION_RULES } else { Join-Path $Root "assets/permission-rules.json" }
$Engine = if ($env:PIA_PERMISSION_ENGINE) { $env:PIA_PERMISSION_ENGINE } else { Join-Path $Root "third-party/pi-permission-rules/lib/rules.js" }
if ($PermissionMode -ne "off") {
    $PermissionExtension = Join-Path $Root "assets/pi-permission.ts"
    if (-not (Test-Path -LiteralPath $PermissionExtension -PathType Leaf)) { Stop-Agent "permission extension missing; refusing an unguarded launch." }
    $PermissionArgs = @("--extension", $PermissionExtension)
    $env:PIA_PERMISSION_RULES = $Rules
    $env:PIA_PERMISSION_ENGINE = $Engine
}

$ModeArgs = @()
$ModePath = if ($env:PIA_PERMISSION_MODES_DIR) { $env:PIA_PERMISSION_MODES_DIR } else { Join-Path $Root "third-party/picc-permission-modes" }
$ModesConfig = if ($env:PIA_PERMISSION_MODES_CONFIG) { $env:PIA_PERMISSION_MODES_CONFIG } else { Join-Path $Root "assets/permission-modes.json" }
$ModeEnabled = if ($env:PIA_PERMISSION_MODES) { $env:PIA_PERMISSION_MODES } else { "on" }
$ModeDependencies = $true
foreach ($Dependency in @("diff", "shell-quote")) {
    if (-not ((Test-Path -LiteralPath (Join-Path $ModePath "node_modules/$Dependency") -PathType Container) -or (Test-Path -LiteralPath (Join-Path $Root "node_modules/$Dependency") -PathType Container))) { $ModeDependencies = $false }
}
if ($ModeEnabled -ne "off" -and (Test-Path -LiteralPath (Join-Path $ModePath "index.ts") -PathType Leaf) -and (Test-Path -LiteralPath $ModesConfig -PathType Leaf) -and $ModeDependencies) {
    $ModeArgs = @("--extension", (Join-Path $ModePath "index.ts"))
    $env:PICC_PERMISSION_MODES_CONFIG_PATH = $ModesConfig
    $env:PICC_PERMISSION_MODE = if ($env:PIA_PERMISSION_MODE) { $env:PIA_PERMISSION_MODE } else { "acceptEdits" }
}

$SpeechArgs = @()
$SpeechEnabled = if ($env:PIA_DEEPSEEK_SPEECH) { $env:PIA_DEEPSEEK_SPEECH } else { "on" }
$SpeechState = "off"
if ($SpeechEnabled -ne "off") {
    $SpeechExtension = Join-Path $Root "assets/deepseek-speech.ts"
    if (Test-Path -LiteralPath $SpeechExtension -PathType Leaf) { $SpeechArgs = @("--extension", $SpeechExtension); $SpeechState = "on" } else { $SpeechState = "unavailable" }
}

$PrepareEnv.PIA_THINKING_CYCLE_KEY = if ($ModeArgs.Count -gt 0) { if ($env:PIA_THINKING_CYCLE_KEY) { $env:PIA_THINKING_CYCLE_KEY } else { "alt+t" } } else { "" }
foreach ($Name in $PrepareEnv.Keys) { [Environment]::SetEnvironmentVariable($Name, [string]$PrepareEnv[$Name], "Process") }
$TavilyState = if ($PrepareEnv.PIA_TAVILY -ne "off" -and $PrepareEnv.TAVILY_API_KEY) { "on" } else { "off" }
if (-not $DryRun) {
    $PrepareOutput = & $Node.Source (Join-Path $Root "assets/prepare-home.mjs")
    if ($LASTEXITCODE -ne 0) { Stop-Agent "could not prepare pi home" }
    $Summary = ConvertFrom-Json -InputObject ($PrepareOutput -join "`n")
    $TavilyState = $Summary.tavily
    Write-Output ("Config: " + (($Summary.files | ForEach-Object { "$($_.file):$($_.state)" }) -join " "))
}
$PermissionState = if ($PermissionMode -eq "off") { "off" } elseif ($PermissionArgs.Count -gt 0 -and (Test-Path -LiteralPath $Rules -PathType Leaf) -and (Test-Path -LiteralPath $Engine -PathType Leaf)) { "on" } else { "degraded" }
if ($PermissionState -eq "degraded" -and $PermissionMode -ne "off") { $env:PIA_PERMISSION_RULES = $Rules; $env:PIA_PERMISSION_ENGINE = $Engine }
$FinalArgs = @("--agent-dir", $AgentDir) + $PermissionArgs + $ModeArgs + $SpeechArgs
if ($PiArgs -notcontains "--model") { $FinalArgs += @("--model", "pi-agent/$($env:PIA_MODEL)") }
if ($PiArgs -notcontains "--tui-mode") { $FinalArgs += @("--tui-mode", $TuiMode) }
$FinalArgs += $PiArgs

if ($env:PIA_OFFLINE -ne "off") { $env:PI_OFFLINE = "1" } else { [Environment]::SetEnvironmentVariable("PI_OFFLINE", $null, "Process") }
if ($env:PIA_SKIP_VERSION_CHECK -ne "off") { $env:PI_SKIP_VERSION_CHECK = "1" } else { [Environment]::SetEnvironmentVariable("PI_SKIP_VERSION_CHECK", $null, "Process") }

if ($env:PIA_AGENTS_LINK -ne "off" -and -not $DryRun) {
    $Template = Join-Path $Root "assets/global-AGENTS.md"
    $AgentsPath = Join-Path $AgentDir "AGENTS.md"
    if (Test-Path -LiteralPath $Template -PathType Leaf) {
        $ExistingLink = Get-Item -LiteralPath $AgentsPath -ErrorAction SilentlyContinue
        if ($ExistingLink -and ($ExistingLink.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            if ($ExistingLink.LinkType -ne "SymbolicLink" -or $ExistingLink.Target -ne $Template) { Stop-Agent "AGENTS.md has an unmanaged link; restore it manually" }
        } elseif ($ExistingLink -and $ExistingLink.PSIsContainer) {
            Stop-Agent "AGENTS.md is a directory; left untouched"
        } else {
            if ($ExistingLink -and [IO.File]::ReadAllText($AgentsPath) -ne [IO.File]::ReadAllText($Template)) {
                $BackupDirectory = Join-Path $Root "backups/agents"
                [void](New-Item -ItemType Directory -Path $BackupDirectory -Force)
                $BackupName = "$(Split-Path $AgentDir -Leaf)-AGENTS.md.$(Get-Date -Format yyyyMMddTHHmmss).$PID"
                Copy-Item -LiteralPath $AgentsPath -Destination (Join-Path $BackupDirectory $BackupName)
            }
            if (-not $ExistingLink) {
                try { New-Item -ItemType SymbolicLink -Path $AgentsPath -Target $Template -ErrorAction Stop | Out-Null } catch { Copy-Item -LiteralPath $Template -Destination $AgentsPath; Write-Warning "AGENTS.md copied; symlink permission unavailable" }
            } elseif ([IO.File]::ReadAllText($AgentsPath) -ne [IO.File]::ReadAllText($Template)) {
                Copy-Item -LiteralPath $Template -Destination $AgentsPath
            }
        }
    } else {
        Write-Warning "global AGENTS template is missing: $Template"
    }
}

Write-Output "Home: $AgentDir"
Write-Output "Route: pi-agent/$($env:PIA_MODEL) via $Protocol @ $BaseUrl"
Write-Output "Permission: $PermissionState"
Write-Output "Modes: $(if ($ModeArgs.Count -gt 0) { $env:PICC_PERMISSION_MODE } else { 'unavailable or off' })"
Write-Output "DeepSeek speech: $SpeechState"
Write-Output "MCP: tavily $TavilyState"
if ($DryRun) {
    Write-Output "Dry run: no home files written"
    Write-Output ("Args: " + (ConvertTo-Json -Compress -InputObject $FinalArgs))
    exit 0
}
& $Pi.Source @FinalArgs
exit $LASTEXITCODE
