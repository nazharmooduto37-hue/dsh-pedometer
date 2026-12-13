<#
  一键把计步器发到 GitHub。跑通版本。

  用法：
    .\publish.ps1 -Token ghp_xxxxxxxx          # 用 PAT（classic，勾 repo）
    .\publish.ps1 -UseStoredCredential         # 用 Windows 凭据管理器里已保存的 GitHub 登录
    .\publish.ps1 -UseStoredCredential -Proxy http://127.0.0.1:7892   # curl 走代理

  流程：建仓库（存在则跳过）→ push main → tag → 打包 tgz → 建 release 并上传资产。
#>
[CmdletBinding()]
param(
  [string]$Token = '',
  [switch]$UseStoredCredential,
  [string]$Proxy = '',
  [string]$Owner = 'nazharmooduto37-hue',
  [string]$RepoName = 'dsh-pedometer',
  [string]$Tag = 'v1.0.0'
)
$ErrorActionPreference = 'Continue'
$env:GIT_TERMINAL_PROMPT = '0'
$env:GCM_INTERACTIVE = 'never'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)




$Dir = Split-Path -Parent $MyInvocation.MyCommand.Path

$tok = if ($Token) { $Token.Trim() } elseif ($UseStoredCredential) { ((('protocol=https
host=github.com

' | & git credential fill) | Where-Object { $ErrorActionPreference = 'Continue'
$env:GIT_TERMINAL_PROMPT = '0'
$env:GCM_INTERACTIVE = 'never'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)




$Dir = Split-Path -Parent $MyInvocation.MyCommand.Path

if ($tok.Length -lt 20) { Write-Host 'NO TOKEN'; exit 1 }

function Gh {
  param([string]$Method, [string]$Url, $Payload)
  $call = @('-s', '--max-time', '60', '-X', $Method,
    '-H', "Authorization: Bearer $tok",
    '-H', 'Accept: application/vnd.github+json',
    '-w', '|||%{http_code}')
  if ($null -ne $Payload) {
    $json = if ($Payload -is [string]) { $Payload } else { $Payload | ConvertTo-Json -Depth 8 -Compress }
    $tmp = Join-Path $env:TEMP 'gh-body.json'
    [System.IO.File]::WriteAllText($tmp, $json, (New-Object System.Text.UTF8Encoding($false)))
    $call += @('--data-binary', "@$tmp")
  }
  $call += $Url
  $text = ((& curl.exe @call) | Out-String)
  $mark = $text.LastIndexOf('|||')
  if ($mark -lt 0) { return [pscustomobject]@{ code = 0; body = $null } }
  $code = 0
  try { $code = [int]$text.Substring($mark + 3).Trim() } catch { $code = 0 }
  $payloadText = $text.Substring(0, $mark)
  $parsed = $null
  try { $parsed = $payloadText | ConvertFrom-Json -ErrorAction Stop } catch { $parsed = $payloadText }
  return [pscustomobject]@{ code = $code; body = $parsed }
}

Write-Host '== 1/6 仓库'
$repoInfo = Gh -Method GET -Url "https://api.github.com/repos/$Owner/$RepoName"
if ($repoInfo.code -eq 200) {
  Write-Host "   已存在 $($repoInfo.body.full_name)"
} else {
  $created = Gh -Method POST -Url 'https://api.github.com/user/repos' -Payload @{
    name = $RepoName
    description = '计步器 · DeepSeek Harness 插件：每会话独立计步与静默计时，5 分钟没加步可「猛踹」做一次不进上下文的卡住分析'
    homepage = "https://github.com/$Owner/$RepoName"
    private = $false
  }
  Write-Host "   建仓库 HTTP $($created.code) $($created.body.full_name)"
  if ($created.code -notin 200, 201) { Write-Host $created.body.message }
}

Write-Host '== 2/6 push main'
Push-Location $Dir
& git remote remove origin 2>$null | Out-Null
& git remote add origin "https://github.com/$Owner/$RepoName.git"
$url = "https://${Owner}:$tok@github.com/$Owner/$RepoName.git"
$pushed = $false
for ($i = 1; $i -le 4; $i++) {
  & git -c credential.helper= -c http.version=HTTP/1.1 -c http.lowSpeedLimit=1 -c http.lowSpeedTime=40 push $url main 2>&1 | Out-String | Write-Host
  if ($LASTEXITCODE -eq 0) { $pushed = $true; break }
  Start-Sleep -Seconds 3
}
Write-Host "   pushed=$pushed"

Write-Host "== 3/6 tag $Tag"
$head = ((& git rev-parse HEAD) | Out-String).Trim()
$tagInfo = Gh -Method GET -Url "https://api.github.com/repos/$Owner/$RepoName/git/ref/tags/$Tag"
if ($tagInfo.code -eq 200) {
  $moved = Gh -Method PATCH -Url "https://api.github.com/repos/$Owner/$RepoName/git/refs/tags/$Tag" -Payload @{ sha = $head; force = $true }
  Write-Host "   移动 tag HTTP $($moved.code)"
} else {
  $newTag = Gh -Method POST -Url "https://api.github.com/repos/$Owner/$RepoName/git/refs" -Payload @{ ref = "refs/tags/$Tag"; sha = $head }
  Write-Host "   新建 tag HTTP $($newTag.code)"
}
Pop-Location

Write-Host '== 4/6 打包'
$stage = Join-Path $env:TEMP 'pd-publish'
Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path (Join-Path $stage 'package') -Force | Out-Null
& robocopy $Dir (Join-Path $stage 'package') /E /XD .git node_modules /NFL /NDL /NJH /NJS /NP | Out-Null
$tgz = Join-Path $env:TEMP "dsh-pedometer-$($Tag.TrimStart('v')).tgz"
Remove-Item $tgz -ErrorAction SilentlyContinue
& tar -czf $tgz -C $stage package
Write-Host "   $(Split-Path -Leaf $tgz) $((Get-Item $tgz).Length) bytes"

Write-Host '== 5/6 release'
$relInfo = Gh -Method GET -Url "https://api.github.com/repos/$Owner/$RepoName/releases/tags/$Tag"
if ($relInfo.code -ne 200) {
  $relInfo = Gh -Method POST -Url "https://api.github.com/repos/$Owner/$RepoName/releases" -Payload @{
    tag_name = $Tag
    name = '计步器 v1.0.0'
    body = "每会话独立计步、实时静默计时、猛踹卡住分析。`n`n- 状态条：步数 / 静默时长（d h m s）/ 最后一步说人话`n- 重置：清零 + 银光带扫过`n- 猛踹：会话在跑且 5 分钟没加步时解锁，三声合成尖叫（鸭/鸡/狗）+ 一次不进上下文的卡住分析"
    draft = $false
    prerelease = $false
  }
}
Write-Host "   release id $($relInfo.body.id) HTTP $($relInfo.code)"

Write-Host '== 6/6 资产'
$upload = @('-s', '--max-time', '180', '-X', 'POST',
  '-H', "Authorization: Bearer $tok",
  '-H', 'Content-Type: application/gzip',
  '-H', 'Accept: application/vnd.github+json',
  '--data-binary', "@$tgz",
  "https://uploads.github.com/repos/$Owner/$RepoName/releases/$($relInfo.body.id)/assets?name=$(Split-Path -Leaf $tgz)")
$assetText = ((& curl.exe @upload) | Out-String)
try {
  $asset = $assetText | ConvertFrom-Json
  Write-Host "   $($asset.name) state=$($asset.state) size=$($asset.size)"
} catch {
  Write-Host "   上传返回：$($assetText.Substring(0, [Math]::Min(200, $assetText.Length)))"
}

Write-Host ''
Write-Host "repo:  https://github.com/$Owner/$RepoName"
Write-Host "page:  https://github.com/$Owner/$RepoName/releases/tag/$Tag"
 -like 'password=*' }) -replace '^password=','').Trim() } else { '' }
if ($tok.Length -lt 20) { Write-Host 'NO TOKEN'; exit 1 }

function Gh {
  param([string]$Method, [string]$Url, $Payload)
  $call = @('-s', '--max-time', '60', '-X', $Method,
    '-H', "Authorization: Bearer $tok",
    '-H', 'Accept: application/vnd.github+json',
    '-w', '|||%{http_code}')
  if ($null -ne $Payload) {
    $json = if ($Payload -is [string]) { $Payload } else { $Payload | ConvertTo-Json -Depth 8 -Compress }
    $tmp = Join-Path $env:TEMP 'gh-body.json'
    [System.IO.File]::WriteAllText($tmp, $json, (New-Object System.Text.UTF8Encoding($false)))
    $call += @('--data-binary', "@$tmp")
  }
  $call += $Url
  $text = ((& curl.exe @call) | Out-String)
  $mark = $text.LastIndexOf('|||')
  if ($mark -lt 0) { return [pscustomobject]@{ code = 0; body = $null } }
  $code = 0
  try { $code = [int]$text.Substring($mark + 3).Trim() } catch { $code = 0 }
  $payloadText = $text.Substring(0, $mark)
  $parsed = $null
  try { $parsed = $payloadText | ConvertFrom-Json -ErrorAction Stop } catch { $parsed = $payloadText }
  return [pscustomobject]@{ code = $code; body = $parsed }
}

Write-Host '== 1/6 仓库'
$repoInfo = Gh -Method GET -Url "https://api.github.com/repos/$Owner/$RepoName"
if ($repoInfo.code -eq 200) {
  Write-Host "   已存在 $($repoInfo.body.full_name)"
} else {
  $created = Gh -Method POST -Url 'https://api.github.com/user/repos' -Payload @{
    name = $RepoName
    description = '计步器 · DeepSeek Harness 插件：每会话独立计步与静默计时，5 分钟没加步可「猛踹」做一次不进上下文的卡住分析'
    homepage = "https://github.com/$Owner/$RepoName"
    private = $false
  }
  Write-Host "   建仓库 HTTP $($created.code) $($created.body.full_name)"
  if ($created.code -notin 200, 201) { Write-Host $created.body.message }
}

Write-Host '== 2/6 push main'
Push-Location $Dir
& git remote remove origin 2>$null | Out-Null
& git remote add origin "https://github.com/$Owner/$RepoName.git"
$url = "https://${Owner}:$tok@github.com/$Owner/$RepoName.git"
$pushed = $false
for ($i = 1; $i -le 4; $i++) {
  & git -c credential.helper= -c http.version=HTTP/1.1 -c http.lowSpeedLimit=1 -c http.lowSpeedTime=40 push $url main 2>&1 | Out-String | Write-Host
  if ($LASTEXITCODE -eq 0) { $pushed = $true; break }
  Start-Sleep -Seconds 3
}
Write-Host "   pushed=$pushed"

Write-Host "== 3/6 tag $Tag"
$head = ((& git rev-parse HEAD) | Out-String).Trim()
$tagInfo = Gh -Method GET -Url "https://api.github.com/repos/$Owner/$RepoName/git/ref/tags/$Tag"
if ($tagInfo.code -eq 200) {
  $moved = Gh -Method PATCH -Url "https://api.github.com/repos/$Owner/$RepoName/git/refs/tags/$Tag" -Payload @{ sha = $head; force = $true }
  Write-Host "   移动 tag HTTP $($moved.code)"
} else {
  $newTag = Gh -Method POST -Url "https://api.github.com/repos/$Owner/$RepoName/git/refs" -Payload @{ ref = "refs/tags/$Tag"; sha = $head }
  Write-Host "   新建 tag HTTP $($newTag.code)"
}
Pop-Location

Write-Host '== 4/6 打包'
$stage = Join-Path $env:TEMP 'pd-publish'
Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path (Join-Path $stage 'package') -Force | Out-Null
& robocopy $Dir (Join-Path $stage 'package') /E /XD .git node_modules /NFL /NDL /NJH /NJS /NP | Out-Null
$tgz = Join-Path $env:TEMP "dsh-pedometer-$($Tag.TrimStart('v')).tgz"
Remove-Item $tgz -ErrorAction SilentlyContinue
& tar -czf $tgz -C $stage package
Write-Host "   $(Split-Path -Leaf $tgz) $((Get-Item $tgz).Length) bytes"

Write-Host '== 5/6 release'
$relInfo = Gh -Method GET -Url "https://api.github.com/repos/$Owner/$RepoName/releases/tags/$Tag"
if ($relInfo.code -ne 200) {
  $relInfo = Gh -Method POST -Url "https://api.github.com/repos/$Owner/$RepoName/releases" -Payload @{
    tag_name = $Tag
    name = '计步器 v1.0.0'
    body = "每会话独立计步、实时静默计时、猛踹卡住分析。`n`n- 状态条：步数 / 静默时长（d h m s）/ 最后一步说人话`n- 重置：清零 + 银光带扫过`n- 猛踹：会话在跑且 5 分钟没加步时解锁，三声合成尖叫（鸭/鸡/狗）+ 一次不进上下文的卡住分析"
    draft = $false
    prerelease = $false
  }
}
Write-Host "   release id $($relInfo.body.id) HTTP $($relInfo.code)"

Write-Host '== 6/6 资产'
$upload = @('-s', '--max-time', '180', '-X', 'POST',
  '-H', "Authorization: Bearer $tok",
  '-H', 'Content-Type: application/gzip',
  '-H', 'Accept: application/vnd.github+json',
  '--data-binary', "@$tgz",
  "https://uploads.github.com/repos/$Owner/$RepoName/releases/$($relInfo.body.id)/assets?name=$(Split-Path -Leaf $tgz)")
$assetText = ((& curl.exe @upload) | Out-String)
try {
  $asset = $assetText | ConvertFrom-Json
  Write-Host "   $($asset.name) state=$($asset.state) size=$($asset.size)"
} catch {
  Write-Host "   上传返回：$($assetText.Substring(0, [Math]::Min(200, $assetText.Length)))"
}

Write-Host ''
Write-Host "repo:  https://github.com/$Owner/$RepoName"
Write-Host "page:  https://github.com/$Owner/$RepoName/releases/tag/$Tag"