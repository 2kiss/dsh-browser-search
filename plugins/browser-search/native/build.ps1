# Builds Browser Search's native Windows host using only components included with Windows/.NET Framework.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $csc)) { throw 'The Windows .NET Framework compiler was not found. Install .NET Framework 4.8 or use the prebuilt native/BrowserSearchHost.exe.' }
$gac = Join-Path $env:WINDIR 'Microsoft.NET\assembly\GAC_MSIL'
$refs = @(
  'System.Drawing.dll',
  'System.Web.Extensions.dll',
  "$gac\UIAutomationClient\v4.0_4.0.0.0__31bf3856ad364e35\UIAutomationClient.dll",
  "$gac\UIAutomationTypes\v4.0_4.0.0.0__31bf3856ad364e35\UIAutomationTypes.dll",
  "$gac\WindowsBase\v4.0_4.0.0.0__31bf3856ad364e35\WindowsBase.dll"
)
& $csc /nologo /target:exe /platform:anycpu /optimize+ "/out:$root\BrowserSearchHost.exe" ($refs | ForEach-Object { '/r:' + $_ }) "$root\BrowserSearchHost.cs"
if ($LASTEXITCODE -ne 0) { throw "Native host compilation failed with exit code $LASTEXITCODE" }
