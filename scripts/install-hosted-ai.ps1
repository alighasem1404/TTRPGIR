# Downloaded as a file from the approved Bookmaker site, not evaluated as a
# remote string. Only the explicit runtime files below are installed.
param([ValidateSet('gpt','claude','both','none')][string]$Mode='gpt', [switch]$VerifyOnly, [string]$SourceDirectory)
$ErrorActionPreference='Stop'
$site='https://alighasem1404.github.io/TTRPGIR/ai-runtime'
$expected=@('book-ai-repair.mjs','BOOK_FORMAT.md','MD_TO_WEB_POLICY.md','scripts/bookmaker-ai-service.mjs','scripts/bookmaker-ai-cli.ps1','scripts/setup-bookmaker-ai.ps1','scripts/run-ai-structure.ps1','scripts/ai-structure-v2.mjs','ai-preprocess/STRUCTURE-REVIEW-V2.md','ai-preprocess/STRUCTURE-PLAN-SCHEMA.json','ai-preprocess/BOOK-REPAIR-SCHEMA.json')
function Approve([string]$Question){return ((Read-Host "$Question [y/N]") -match '^(y|yes)$')}
if($SourceDirectory -and !$VerifyOnly){throw 'Local source is only supported in verification mode.'}
try {
    if($SourceDirectory){$SourceDirectory=(Resolve-Path -LiteralPath $SourceDirectory).Path;$manifest=Get-Content -LiteralPath (Join-Path $SourceDirectory 'manifest.json') -Raw | ConvertFrom-Json}
    else{$manifest=Invoke-RestMethod -Uri "$site/manifest.json" -TimeoutSec 60}
    if($manifest.format -cne 'ttrpgir-ai-runtime-v1' -or $manifest.version -cnotmatch '^[a-f0-9]{16}$' -or @($manifest.files).Count -ne $expected.Count){throw 'Invalid runtime manifest.'}
    foreach($name in $expected){$matches=@($manifest.files|Where-Object {$_.path -ceq $name});if($matches.Count -ne 1 -or $matches[0].sha256 -cnotmatch '^[a-f0-9]{64}$'){throw "Missing or invalid runtime entry: $name"}}
    if($VerifyOnly -and $SourceDirectory){
        foreach($name in $expected){$entry=$manifest.files|Where-Object {$_.path -ceq $name};$file=Join-Path (Join-Path $SourceDirectory 'files') $name;if((Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash.ToLowerInvariant() -cne $entry.sha256){throw "Hash mismatch: $name"}}
        Write-Host "Verified runtime $($manifest.version): $($expected.Count) files. Nothing installed.";exit 0
    }
    if($VerifyOnly){throw 'VerifyOnly requires a local source directory.'}
    Write-Host "Bookmaker local AI runtime $($manifest.version) from $site" -ForegroundColor Cyan
    if(!(Approve 'Install or update this local runtime? No book or account data will be downloaded')){exit 0}
    $home=Join-Path $env:LOCALAPPDATA 'TTRPGIR\BookmakerAI'
    $runtime=Join-Path $home "versions\$($manifest.version)"
    $data=Join-Path $home 'data'
    New-Item -ItemType Directory -Path $runtime,$data -Force|Out-Null
    foreach($name in $expected){
        $entry=$manifest.files|Where-Object {$_.path -ceq $name};$target=Join-Path $runtime $name
        New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force|Out-Null
        if((Test-Path -LiteralPath $target) -and (Get-FileHash -Algorithm SHA256 -LiteralPath $target).Hash.ToLowerInvariant() -ceq $entry.sha256){continue}
        $partial=$target+'.download-'+[Guid]::NewGuid().ToString('N')
        try {
            Write-Host "Downloading $name"
            Invoke-WebRequest -UseBasicParsing -Uri "$site/files/$name" -OutFile $partial -TimeoutSec 120
            if((Get-FileHash -Algorithm SHA256 -LiteralPath $partial).Hash.ToLowerInvariant() -cne $entry.sha256){throw "Hash mismatch: $name"}
            if(Test-Path -LiteralPath $target){throw "Existing runtime file differs: $target. Preserve it and use a clean runtime version."}
            Move-Item -LiteralPath $partial -Destination $target
        } finally {if(Test-Path -LiteralPath $partial){Remove-Item -LiteralPath $partial}}
    }
    Write-Host 'Runtime files verified. No Git checkout or website copy was installed.' -ForegroundColor Green
    # A small launcher points at the current version; private job data stays
    # separate so updates and restarts can reuse completed checkpoints.
    $launcher=Join-Path $home 'Start-Bookmaker-AI.cmd'
    $cmd="@echo off`r`nset `"BOOKMAKER_AI_STORE=%~dp0data`"`r`npowershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File `"%~dp0versions\$($manifest.version)\scripts\setup-bookmaker-ai.ps1`" -Mode none -NoLogin`r`n"
    Set-Content -LiteralPath $launcher -Value $cmd -Encoding ascii
    if(Approve 'Start the companion automatically when you sign into Windows?'){
        $startup=[Environment]::GetFolderPath('Startup')
        $shortcut=Join-Path $startup 'TTRPGIR Bookmaker AI.cmd'
        Set-Content -LiteralPath $shortcut -Value '@echo off', 'call "%LOCALAPPDATA%\TTRPGIR\BookmakerAI\Start-Bookmaker-AI.cmd"' -Encoding ascii
        Write-Host 'Startup shortcut created. Remove TTRPGIR Bookmaker AI.cmd from your Startup folder to disable it.'
    }
    $env:BOOKMAKER_AI_STORE=$data
    Write-Host "You can restart the companion later with $launcher"
    Write-Host 'Return to the hosted website after startup and enter the one-time pairing code printed in the terminal.'
    & powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File (Join-Path $runtime 'scripts/setup-bookmaker-ai.ps1') -Mode $Mode
    exit $LASTEXITCODE
} catch {Write-Error -ErrorAction Continue $_.Exception.Message;exit 1}
