# The built-in Windows PowerShell bootstraps Node/PowerShell 7, before either
# is assumed to exist. All software installations require user approval.
param([ValidateSet('gpt','claude','both','none')][string]$Mode, [switch]$OpenLocal, [switch]$NoLogin, [switch]$VerifyAuthHandling)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location -LiteralPath $root

function Refresh-Path {
    $machine = [Environment]::GetEnvironmentVariable('Path','Machine')
    $user = [Environment]::GetEnvironmentVariable('Path','User')
    $extra = @("$env:ProgramFiles\nodejs", "$env:ProgramFiles\PowerShell\7", "$env:APPDATA\npm", "$env:LOCALAPPDATA\Microsoft\WinGet\Links")
    $env:Path = ((@($machine,$user,$env:Path) + $extra) -join ';' -split ';' | Where-Object { $_ } | Select-Object -Unique) -join ';'
}
function Approve([string]$Question) { return ((Read-Host "$Question [y/N]") -match '^(y|yes)$') }
function Install-Winget([string]$Name,[string]$Id,[string]$Guide) {
    if (!(Approve "Install $Name using Windows Package Manager?")) { return $false }
    if (!(Get-Command winget.exe -ErrorAction SilentlyContinue)) {
        Write-Warning "WinGet is unavailable. Install $Name from $Guide and rerun setup."
        if (Approve 'Open the official installation guide?') { Start-Process $Guide }
        return $false
    }
    & winget.exe install --id $Id --exact --accept-package-agreements --accept-source-agreements | Out-Host
    $code = $LASTEXITCODE
    Refresh-Path
    if ($code -ne 0) { Write-Warning "Installer returned $code. Check its output; restart the terminal if needed."; return $false }
    return $true
}
function Node-Ready {
    if (!(Get-Command node.exe -ErrorAction SilentlyContinue)) { return $false }
    & node.exe -e 'process.exit(parseInt(process.versions.node)>=24?0:1)' | Out-Null
    return ($LASTEXITCODE -eq 0)
}
function Has-Cli([string]$Provider) {
    if (!(Get-Command pwsh.exe -ErrorAction SilentlyContinue)) { return $false }
    $command = if ($Provider -eq 'gpt') { 'codex' } else { 'claude' }
    & pwsh.exe -NoProfile -NonInteractive -Command "if (Get-Command $command -ErrorAction SilentlyContinue) { exit 0 }; exit 1" | Out-Null
    return ($LASTEXITCODE -eq 0)
}
function Test-SubscriptionStatus([string]$Provider, [string]$ProbeCommand) {
    # Codex commonly prints successful login status to stderr. In Windows
    # PowerShell 5, merging a native child's stderr with ErrorActionPreference
    # Stop can terminate even when the command succeeds. Scope Continue to the
    # probe only and evaluate the native exit code explicitly.
    $ErrorActionPreference = 'Continue'
    if (!$ProbeCommand) { $ProbeCommand = if ($Provider -eq 'gpt') { '& codex login status; exit $LASTEXITCODE' } else { '& claude auth status; exit $LASTEXITCODE' } }
    if ($Provider -eq 'gpt') {
        $status = @(& pwsh.exe -NoProfile -NonInteractive -Command $ProbeCommand 2>&1)
        $code = $LASTEXITCODE
        return ($code -eq 0 -and ($status -join ' ') -match 'Logged in using ChatGPT')
    }
    $status = @(& pwsh.exe -NoProfile -NonInteractive -Command $ProbeCommand 2>$null)
    $code = $LASTEXITCODE
    if ($code -ne 0) { return $false }
    try { return (($status -join "`n" | ConvertFrom-Json).authMethod -eq 'claude.ai') } catch { return $false }
}
function Setup-Provider([string]$Provider) {
    $name = if ($Provider -eq 'gpt') { 'Codex CLI' } else { 'Claude Code' }
    if (!(Has-Cli $Provider)) {
        if ($Provider -eq 'claude') {
            [void](Install-Winget 'Claude Code' 'Anthropic.ClaudeCode' 'https://code.claude.com/docs/en/setup')
        } elseif (Approve 'Install Codex CLI using npm (@openai/codex)?') {
            if (Get-Command npm.cmd -ErrorAction SilentlyContinue) {
                & npm.cmd install -g '@openai/codex'
                if ($LASTEXITCODE -ne 0) { Write-Warning 'Codex installation did not complete.' }
                Refresh-Path
            } else { Write-Warning 'npm is missing. Repair/install Node.js and rerun this command.' }
        }
    }
    if (!(Has-Cli $Provider)) { Write-Warning "$name is not available yet. You can install it later in AI Setup & Diagnostics."; return }
    Write-Host "  [OK] $name found."
    if ($NoLogin) { return }
    if (($Provider -eq 'gpt' -and $env:OPENAI_API_KEY) -or ($Provider -eq 'claude' -and $env:ANTHROPIC_API_KEY)) {
        Write-Warning "$name has an API-key environment variable set. Remove it before using subscription mode."; return
    }
    $loggedIn = Test-SubscriptionStatus $Provider
    if ($loggedIn) { Write-Host "  [OK] $name subscription login."; return }
    if (Approve "$name is not signed into a subscription. Sign in now?") {
        # Interactive CLI messages may also use stderr; don't abort the setup
        # on informational text, but report a real failed sign-in exit code.
        $ErrorActionPreference = 'Continue'
        if ($Provider -eq 'gpt') { & pwsh.exe -NoProfile -Command '& codex login' }
        else { & pwsh.exe -NoProfile -Command '& claude auth login' }
        if ($LASTEXITCODE -ne 0) { Write-Warning "$name sign-in exited with code $LASTEXITCODE. Check diagnostics after setup." }
    }
}

if ($VerifyAuthHandling) {
    # Offline regression: exercise actual Windows PowerShell-to-native stderr
    # behavior without accessing any user account or installing anything.
    if (!(Test-SubscriptionStatus 'gpt' "Write-Error 'Logged in using ChatGPT' -ErrorAction Continue; exit 0")) { throw 'Successful stderr login probe was rejected.' }
    if (Test-SubscriptionStatus 'gpt' "Write-Error 'Logged in using ChatGPT' -ErrorAction Continue; exit 1") { throw 'Failed native login probe was accepted.' }
    if (Test-SubscriptionStatus 'gpt' "Write-Error 'Not logged in' -ErrorAction Continue; exit 0") { throw 'Unconfirmed subscription was accepted.' }
    if (!(Test-SubscriptionStatus 'claude' "@{authMethod='claude.ai'} | ConvertTo-Json -Compress; exit 0")) { throw 'Claude subscription probe was rejected.' }
    Write-Host 'Subscription probes passed: informational stderr, exit code, and Claude JSON.'; exit 0
}

try {
    Refresh-Path
    Write-Host '[1/4] Check Node.js 24+' -ForegroundColor Cyan
    if (!(Node-Ready)) {
        [void](Install-Winget 'Node.js LTS (24 or newer)' 'OpenJS.NodeJS.LTS' 'https://nodejs.org/en/download')
        if (!(Node-Ready)) { throw 'Node.js 24+ is required. Install it, then run Start-Bookmaker-AI.cmd again.' }
    }
    Write-Host '  [OK] Node.js ready.'
    Write-Host '[2/4] Check PowerShell 7' -ForegroundColor Cyan
    if (!(Get-Command pwsh.exe -ErrorAction SilentlyContinue)) { [void](Install-Winget 'PowerShell 7' 'Microsoft.PowerShell' 'https://learn.microsoft.com/powershell/scripting/install/installing-powershell-on-windows') }
    if (Get-Command pwsh.exe -ErrorAction SilentlyContinue) { Write-Host '  [OK] PowerShell 7 ready.' }
    else { Write-Warning 'PowerShell 7 is missing; the companion can open, but AI tasks require it.' }
    Write-Host '[3/4] Check selected AI provider(s)' -ForegroundColor Cyan
    if (!$Mode) {
        if ((Has-Cli 'gpt') -and (Has-Cli 'claude')) { $Mode = 'none'; Write-Host '  Both CLIs already installed. Use Bookmaker diagnostics to check subscriptions if needed.' }
        elseif (Has-Cli 'gpt') { $Mode = 'gpt' }
        elseif (Has-Cli 'claude') { $Mode = 'claude' }
        else {
            $choice = Read-Host 'Setup provider: [G] GPT only (default), [C] Claude only, [B] both, [S] skip'
            $Mode = switch ($choice.ToLowerInvariant()) { 'c' {'claude'} 'b' {'both'} 's' {'none'} default {'gpt'} }
        }
    }
    if (Get-Command pwsh.exe -ErrorAction SilentlyContinue) {
        if ($Mode -eq 'gpt' -or $Mode -eq 'both') { Setup-Provider 'gpt' }
        if ($Mode -eq 'claude' -or $Mode -eq 'both') { Setup-Provider 'claude' }
    }
    Write-Host '[4/4] Start local companion' -ForegroundColor Cyan
    try {
        $existing = Invoke-RestMethod -Uri 'http://127.0.0.1:5510/api/bookmaker-ai/status' -TimeoutSec 2
        if ($existing.connected) {
            if ($existing.version -ge 2) {
                $pair = Invoke-RestMethod -Uri 'http://127.0.0.1:5510/api/bookmaker-ai/pairing-code' -Headers @{'X-Bookmaker-Token'=$existing.token} -TimeoutSec 2
                Write-Host "  One-time hosted pairing code: $($pair.code)" -ForegroundColor Green
            } elseif ($env:BOOKMAKER_AI_STORE) { Write-Warning 'An older local service is running. Close its terminal, then restart this launcher for hosted pairing.' }
            Write-Host '  [OK] Companion already running. Return to your Bookmaker tab; the indicator will reconnect.' -ForegroundColor Green
            if ($OpenLocal) { Start-Process 'http://127.0.0.1:5510/bookmaker.html' }
            exit 0
        }
    } catch { }
    if ($env:BOOKMAKER_AI_STORE) { Write-Host '  Keep this terminal open. Return to https://alighasem1404.github.io/TTRPGIR/bookmaker.html and pair using the displayed code.' }
    else { Write-Host '  Keep this terminal open. Your existing Live Server Bookmaker on port 5500/5501 connects automatically.'; Write-Host '  Or open http://127.0.0.1:5510/bookmaker.html if you do not use Live Server.' }
    $argsNode = @('scripts/bookmaker-ai-service.mjs'); if ($OpenLocal) { $argsNode += '--open' }
    & node.exe @argsNode
    exit $LASTEXITCODE
} catch { Write-Error -ErrorAction Continue $_.Exception.Message; exit 1 }
