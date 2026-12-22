param([Parameter(Mandatory=$true)][string]$FixtureConfig)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
$OutputEncoding=[Console]::OutputEncoding
$c=Get-Content -LiteralPath $FixtureConfig -Raw -Encoding UTF8|ConvertFrom-Json
$sourceRoot=Split-Path $PSScriptRoot -Parent
$workspace=[IO.Path]::GetFullPath((Split-Path $sourceRoot -Parent))
$root=[IO.Path]::GetFullPath($c.evidenceRoot)
if(-not $root.StartsWith($workspace+'\',[StringComparison]::OrdinalIgnoreCase) -or -not $root.Contains('.build-cache')){throw 'Unsafe installation evidence root'}
if(-not $c.packageName.StartsWith('reference-install-verification-') -or $c.executableName -ne 'reference-install-verification'){throw 'Not an isolated verification identity'}
if(-not ([IO.Path]::GetFullPath($c.installer)).StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Installer must belong to the isolated fixture root'}
$install=Join-Path $root 'installed-app'
if(Test-Path -LiteralPath $install){throw 'Previous installation exists; inspect and uninstall it before retrying'}
$env:TEMP=Join-Path $root 'temp';$env:TMP=$env:TEMP
$env:APPDATA=Join-Path $root 'roaming';$env:LOCALAPPDATA=Join-Path $root 'local'
foreach($p in @($env:TEMP,$env:APPDATA,$env:LOCALAPPDATA)){New-Item -ItemType Directory -Path $p -Force|Out-Null}
function ProductionFingerprint {
  $rows=@(foreach($key in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall','HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall')){
    Get-ChildItem -LiteralPath $key -ErrorAction SilentlyContinue|ForEach-Object{$v=Get-ItemProperty -LiteralPath $_.PSPath;if($v.DisplayName -like '视频二创AI助手 3.0*'){[pscustomobject]@{Key=$_.PSChildName;Name=$v.DisplayName;Version=$v.DisplayVersion;Path=$v.InstallLocation;Uninstall=$v.UninstallString}}}
  })
  $json=ConvertTo-Json -InputObject @($rows|Sort-Object Key) -Compress
  [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($json)))
}
$before=ProductionFingerprint
$userData=Join-Path $env:APPDATA $c.packageName
New-Item -ItemType Directory -Path $userData -Force|Out-Null
# 仅给随机安装身份种入隔离绑定，绝不使用真实授权地址或凭据。
[IO.File]::WriteAllText((Join-Path $userData 'auth-server-binding.json'),'{"version":1,"url":"https://auth.install-smoke.test"}',[Text.UTF8Encoding]::new($false))
try {
$installer=Start-Process -FilePath $c.installer -ArgumentList @('/S','/CURRENTUSER',('/D='+$install)) -WindowStyle Hidden -PassThru
if(-not $installer.WaitForExit(180000)){throw 'Verification installer timed out'}
if($installer.ExitCode -ne 0){throw ('Verification installer failed: '+$installer.ExitCode)}
$exe=Join-Path $install ($c.executableName+'.exe')
if(-not(Test-Path -LiteralPath $exe)){throw 'Installed application missing'}
$installedVersion=(Get-Item -LiteralPath $exe).VersionInfo.ProductVersion
if(([version]$installedVersion).Build -ne 1){throw 'Installed executable version mismatch'}
$native=Start-Process -FilePath $exe -ArgumentList ('--user-data-dir='+$userData) -WindowStyle Hidden -PassThru
$started=$false;$loaded=$false;$entries=@()
try {
  $until=(Get-Date).AddSeconds(30)
  do {
    Start-Sleep -Milliseconds 300
    $entries=@(Get-ChildItem -LiteralPath (Join-Path $userData 'logs') -File -Filter '*.log' -ErrorAction SilentlyContinue|ForEach-Object{Get-Content -LiteralPath $_.FullName -Encoding UTF8|ForEach-Object{try{$_|ConvertFrom-Json}catch{}}})
    $started=[bool]($entries|Where-Object{$_.event -eq 'app.start' -and $_.appVersion -eq '3.0.1'})
    $loaded=[bool]($entries|Where-Object{$_.event -eq 'window.loaded'})
  }while(-not($started -and $loaded) -and (Get-Date) -lt $until -and -not $native.HasExited)
  if(-not($started -and $loaded)){throw 'Installed native executable did not load its renderer'}
  if($entries|Where-Object{$_.event -in @('window.load-failed','window.preload-error','window.renderer-gone')}){throw 'Installed native renderer reported failure'}
}finally{
  if(-not $native.HasExited){$null=$native.CloseMainWindow();if(-not $native.WaitForExit(5000)){Stop-Process -Id $native.Id}}
}
$mediaRoot=Join-Path $install 'resources/reference-media'
$mediaModule=Join-Path $install 'resources/app.asar/dist-electron/services/referenceMedia.js'
$electron=Join-Path $sourceRoot 'node_modules/electron/dist/electron.exe'
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$media=Start-Process -FilePath $electron -ArgumentList @((Join-Path $PSScriptRoot 'referenceMediaSmoke.cjs'),$mediaRoot,$mediaModule,(Join-Path $root 'installed-media')) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $root 'installed-media.stdout.log') -RedirectStandardError (Join-Path $root 'installed-media.stderr.log')
if(-not $media.WaitForExit(210000)){throw 'Installed media smoke timed out'}
if($media.ExitCode -ne 0){throw 'Installed media smoke failed; see evidence logs'}
$uninstaller=@(Get-ChildItem -LiteralPath $install -File -Filter '*Uninstall*.exe')
if($uninstaller.Count -ne 1){throw 'Ambiguous verification uninstaller'}
$u=Start-Process -FilePath $uninstaller[0].FullName -ArgumentList @('/S',('_?='+$install)) -WindowStyle Hidden -PassThru
if(-not $u.WaitForExit(90000) -or $u.ExitCode -ne 0){throw 'Verification uninstall failed'}
$until=(Get-Date).AddSeconds(20)
while((Test-Path -LiteralPath $exe) -and (Get-Date) -lt $until){Start-Sleep -Milliseconds 250}
if(Test-Path -LiteralPath $exe){throw 'Installed verification executable not removed'}
$after=ProductionFingerprint
if($before -ne $after){throw 'Production installation registry changed'}
$result=[ordered]@{success=$true;version='3.0.1';verificationIdentityOnly=$true;realProductionInstallerOverinstall=$false;installer=$c.installer;installedNativeRenderer=$loaded;installedMedia=$true;uninstall=$true;productionRegistryUnchanged=$true;paidModelCalls=0}
[IO.File]::WriteAllText((Join-Path $root 'evidence.json'),($result|ConvertTo-Json -Depth 4),[Text.UTF8Encoding]::new($false))
$result|ConvertTo-Json -Depth 4
} catch {
  [IO.File]::WriteAllText((Join-Path $root 'failure.log'),($_|Out-String),[Text.UTF8Encoding]::new($false))
  throw
} finally {
  # 无论验收在哪一步失败，都仅尝试卸载本次独立身份，避免遗留测试安装。
  if($exe -and (Test-Path -LiteralPath $exe -ErrorAction SilentlyContinue)){
    try {
      $left=@(Get-ChildItem -LiteralPath $install -File -Filter '*Uninstall*.exe')
      if($left.Count -eq 1){$cleanup=Start-Process -FilePath $left[0].FullName -ArgumentList @('/S',('_?='+$install)) -WindowStyle Hidden -PassThru;$null=$cleanup.WaitForExit(90000)}
    } catch { Write-Warning ('Failure cleanup could not uninstall fixture: '+$_.Exception.Message) }
  }
}