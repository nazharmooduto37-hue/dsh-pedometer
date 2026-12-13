<#
  一键把计步器发到 GitHub。

  两种用法（任选）：

  1) 有 PAT（classic，勾 repo）：
     .\publish.ps1 -Token ghp_xxxxxxxx

  2) 没有 token，但代理已开、凭据管理器里已有 GitHub 登录：
     $env:HTTPS_PROXY='http://127.0.0.1:7892'; .\publish.ps1 -UseStoredCredential

  做的事：建仓库（存在则跳过） → push main → 打 tag v1.0.0 → 打包 tgz → 建 release 并上传资产。
  结束时打印仓库地址与发布页地址。
#>
[CmdletBinding()]
param(
  [string]$Token = $env:GH_TOKEN,
  [string]$Proxy = '',
  [string]$Owner = 'nazharmooduto37-hue',
  [string]$Repo = 'dsh-pedometer',
  [string]$Tag = 'v1.0.0',
  [switch]$UseStoredCredential
)

$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$git = 'git'
$env:GIT_TERMINAL_PROMPT = '0'
$env:GCM_INTERACTIVE = 'never'

function Api {
  param([string]$Method, [string]$Url, $Body, [switch]$Raw)
  $curlArgs = @('-s', '-X', $Method, '-H', "Authorization: Bearer $script:tok", '-H', 'Accept: application/vnd.github+json', '-w', "`n%{http_code}")
  if ($Proxy -ne '') { $curlArgs = @('-x', $Proxy) + $args }
  if ($null -ne $Body) {
    $json = if ($Body -is [string]) { $Body } else { $Body | ConvertTo-Json -Depth 8 -Compress }
    $tmp = Join-Path $env:TEMP 'pd-api-body.json'
    [System.IO.File]::WriteAllText($tmp, $json, (New-Object System.Text.UTF8Encoding($false)))
    $curlArgs += @('--data-binary', "@$tmp")
  }
  $args += $Url
  $raw = & curl.exe @curlArgs
  $text = ($raw | Out-String)
  $idx = $text.LastIndexOf("`n")
  if ($idx -lt 0) { throw "curl 无响应：$Url" }
  $code = [int]$text.Substring($idx + 1).Trim()
  $payload = $text.Substring(0, $idx)
  if ($Raw) { return $payload }
  return [pscustomobject]@{ status = $code; body = ($payload | ConvertFrom-Json -ErrorAction SilentlyContinue) }
}

if (-not $UseStoredCredential) {
  if ([string]::IsNullOrWhiteSpace($Token)) { throw '需要 -Token <PAT>（classic，勾 repo），或 -UseStoredCredential 走 Windows 里已保存的 GitHub 登录' }
  $script:tok = $Token.Trim()
} else {
  $out = ("protocol=https`nhost=github.com`n`n" | & $git credential fill 2>&1)
  $line = $out | Where-Object { $_ -like 'password=*' }
  if (-not $line) { throw '凭据管理器里没有可用 token，先登录一次 GitHub 或改用 -Token' }
  $script:tok = ($line -replace '^password=','').Trim()
}

Write-Host "[1/5] 建仓库 $Owner/$Repo"
$exists = Api -Method GET -Url "https://api.github.com/repos/$Owner/$Repo"
if ($exists.status -ne 200) {
  $created = Api -Method POST -Url 'https://api.github.com/user/repos' -Body @{
    name = $Repo
    description = '计步器 · DeepSeek Harness 插件：每会话独立计步与静默计时，5 分钟没加步可「猛踹」做一次不进上下文的卡住分析'
    homepage = "https://github.com/$Owner/$Repo"
    private = $false
  }
  if ($created.status -notin 200, 201) { throw "建仓库失败：$($created.status) $($created.body.message)" }
  Write-Host "      已创建"
} else {
  Write-Host "      已存在，跳过"
}

Write-Host "[2/5] push main"
Push-Location $dir
try {
  & $git remote remove origin 2>$null | Out-Null
  & $git remote add origin "https://github.com/$Owner/$Repo.git"
  $url = "https://${Owner}:$($script:tok)@github.com/$Owner/$Repo.git"
  & $git -c credential.helper= -c http.version=HTTP/1.1 -c http.lowSpeedLimit=1 -c http.lowSpeedTime=40 push $url main 2>&1 | Out-String | Write-Host
  if ($LASTEXITCODE -ne 0) { throw "push 失败（exit $LASTEXITCODE）。若网络不通，先开代理并加 -Proxy http://127.0.0.1:7892" }

  Write-Host "[3/5] 打 tag $Tag"
  $head = (& $git rev-parse HEAD).Trim()
  $tagRef = Api -Method GET -Url "https://api.github.com/repos/$Owner/$Repo/git/ref/tags/$Tag"
  if ($tagRef.status -eq 200) {
    Api -Method PATCH -Url "https://api.github.com/repos/$Owner/$Repo/git/refs/tags/$Tag" -Body @{ sha = $head; force = $true } | Out-Null
  } else {
    $made = Api -Method POST -Url "https://api.github.com/repos/$Owner/$Repo/git/refs" -Body @{ ref = "refs/tags/$Tag"; sha = $head }
    if ($made.status -notin 200, 201) { throw "打 tag 失败：$($made.status) $($made.body.message)" }
  }
} finally {
  Pop-Location
}

Write-Host "[4/5] 打包 tgz"
$stage = Join-Path $env:TEMP 'pedometer-pack'
Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path (Join-Path $stage 'package') -Force | Out-Null
& robocopy $dir (Join-Path $stage 'package') /E /XD .git node_modules /NFL /NDL /NJH /NJS /NP | Out-Null
$tgz = Join-Path $env:TEMP "dsh-pedometer-$($Tag.TrimStart('v')).tgz"
Remove-Item $tgz -ErrorAction SilentlyContinue
& tar -czf $tgz -C $stage package
Write-Host "      $tgz ($((Get-Item $tgz).Length) bytes)"

Write-Host "[5/5] 建 release 并上传"
$rel = Api -Method GET -Url "https://api.github.com/repos/$Owner/$Repo/releases/tags/$Tag"
if ($rel.status -ne 200) {
  $rel = Api -Method POST -Url "https://api.github.com/repos/$Owner/$Repo/releases" -Body @{
    tag_name = $Tag
    name = '计步器 v1.0.0'
    body = "每会话独立计步、实时静默计时、猛踹卡住分析。`n`n- 状态条：步数 · 距上一步多久 · 最近一步`n- 重置带银光带扫过`n- 猛踹：会话在跑且 5 分钟没加步时解锁，三声合成尖叫 + 卡住分析（不进上下文）"
    draft = $false
    prerelease = $false
  }
  if ($rel.status -notin 200, 201) { throw "建 release 失败：$($rel.status) $($rel.body.message)" }
}
$relId = $rel.body.id
$curlArgs = @('-s', '-X', 'POST', '-H', "Authorization: Bearer $script:tok", '-H', 'Content-Type: application/gzip', '-H', 'Accept: application/vnd.github+json', '--data-binary', "@$tgz")
if ($Proxy -ne '') { $curlArgs = @('-x', $Proxy) + $args }
$asset = & curl.exe @curlArgs "https://uploads.github.com/repos/$Owner/$Repo/releases/$relId/assets?name=$(Split-Path -Leaf $tgz)"
Write-Host "      资产：$(Split-Path -Leaf $tgz)"

Write-Host ''
Write-Host "仓库：https://github.com/$Owner/$Repo"
Write-Host "发布：https://github.com/$Owner/$Repo/releases/tag/$Tag"
