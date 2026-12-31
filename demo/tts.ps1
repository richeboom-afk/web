# Speaks each scene's narration with a built-in Windows voice and saves one WAV per scene.
param(
  [Parameter(Mandatory = $true)][string]$ScenesJson,
  [Parameter(Mandatory = $true)][string]$OutDir,
  [string]$Voice = "Microsoft Zira Desktop",
  [int]$Rate = 0   # -10 (slow) .. 10 (fast)
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Speech
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$scenes = Get-Content -Raw -Path $ScenesJson | ConvertFrom-Json
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$synth.SelectVoice($Voice)
$synth.Rate = $Rate

foreach ($scene in $scenes) {
  $file = Join-Path $OutDir "$($scene.id).wav"
  $synth.SetOutputToWaveFile($file)
  $synth.Speak($scene.narration)
  $synth.SetOutputToNull()
  Write-Output "spoke $($scene.id)"
}
$synth.Dispose()
