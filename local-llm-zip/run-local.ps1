<#  One command: Homebrewery .md + its PDF -> Bookmaker ZIP, structure by a local Ollama model.
    pwsh -File run-local.ps1 -Md "C:\books\Golden Dungeons New.txt" -Pdf "C:\books\Golden Dungeons.pdf"
    Options: -Model gpt-oss:20b  -Ctx 16384  -NoLlm (rules only)  -OutDir <folder>
    Needs: Node 18+, Python 3.10+, Chrome or Edge, Ollama running with the model pulled.
    First run installs: python -m pip install pymupdf pillow numpy playwright            #>
param([Parameter(Mandatory)][string]$Md, [Parameter(Mandatory)][string]$Pdf,
      [string]$Model = 'gpt-oss:20b', [int]$Ctx = 16384, [switch]$NoLlm, [string]$OutDir = '')
$ErrorActionPreference = 'Stop'
foreach ($f in @($Md, $Pdf)) {
  if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { throw "File not found: $f  (give the real path of the .md/.txt and of the PDF exported from it)" }
}
$Md = (Resolve-Path -LiteralPath $Md).Path; $Pdf = (Resolve-Path -LiteralPath $Pdf).Path
$env:PYTHONIOENCODING = 'utf-8'
$kit = $PSScriptRoot
$name = [IO.Path]::GetFileNameWithoutExtension($Md)
if (-not $OutDir) { $OutDir = Join-Path (Split-Path $Md -Parent) "$name - bookmaker" }
$work = Join-Path $OutDir 'work'
New-Item -ItemType Directory -Force -Path $work | Out-Null
$py = (Get-Command python -ErrorAction SilentlyContinue) ?? (Get-Command py -ErrorAction SilentlyContinue)
if (-not $py) { throw 'Python not found. Install Python 3 and run: python -m pip install pymupdf pillow numpy playwright' }
function Step($t) { Write-Host "`n=== $t ===" -ForegroundColor Cyan }
function Run($exe, [string[]]$a) { & $exe @a; if ($LASTEXITCODE) { throw "Failed: $exe $($a -join ' ')" } }

if (-not $NoLlm) {
  try { $tags = Invoke-RestMethod http://localhost:11434/api/tags -TimeoutSec 5 }
  catch { throw 'Ollama is not reachable on http://localhost:11434. Start Ollama (or use -NoLlm).' }
  if (-not ($tags.models.name -contains $Model -or $tags.models.name -contains "${Model}:latest")) { throw "Model $Model not pulled. Run: ollama pull $Model" }
}

Step '1/4 PDF images -> matched to .md links'
Run $py.Source @("$kit\tools\extract_pdf_images.py", $Md, $Pdf, "$work\pdf")

Step '2/4 v2 structure: prepare'
Run node @("$kit\tools\v2_structure.mjs", 'prepare', $Md, "$work\v2")
Get-Content "$work\v2\frontmatter.txt"

Step "3/4 v2 structure: plan ($(if ($NoLlm) {'rules only'} else {"rules + $Model"}))"
$planArgs = @("$kit\tools\local_llm_plan.py", $Md, "$work\v2", '--model', $Model, '--ctx', "$Ctx")
if ($NoLlm) { $planArgs += '--no-llm' }
Run $py.Source $planArgs
Run node @("$kit\tools\v2_structure.mjs", 'build', $Md, "$work\v2\plan.json", "$work\v2")

Step '4/4 Bookmaker ZIP (Bookmaker''s own export) + Reader check'
Run $py.Source @("$kit\tools\build_bookmaker_zip.py", "$work\v2\$name.web.md", "$work\pdf", "$OutDir\$name.zip")

Write-Host "`nDone: $OutDir\$name.zip" -ForegroundColor Green
Write-Host "Check: $work\pdf\review.png (image matches), $work\v2\tree.txt (contents tree), $OutDir\reader-check-1.png"
