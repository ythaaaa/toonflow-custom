[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = "Medium")]
param(
  [string]$ConfigPath,
  [string]$ManifestPath
)

$ErrorActionPreference = "Stop"

if (-not $ConfigPath) {
  if (-not $env:USERPROFILE) { throw "无法确定当前用户目录；请通过 -ConfigPath 指定 Codex config.toml" }
  $ConfigPath = Join-Path $env:USERPROFILE ".codex\config.toml"
}

$repoDirectory = Split-Path -Parent $PSScriptRoot
if (-not $ManifestPath) {
  $ManifestPath = Join-Path $repoDirectory "codexBridge\toonflowMcpTools.json"
}

if (-not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) {
  throw "Codex 配置文件不存在：$ConfigPath。先通过 Toonflow 设置中的 MCP 配置建立 toonflow 服务项，再运行本脚本。"
}
if (-not (Test-Path -LiteralPath $ManifestPath -PathType Leaf)) {
  throw "Toonflow MCP 工具清单不存在：$ManifestPath"
}

$configItem = Get-Item -LiteralPath $ConfigPath
if ($configItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
  throw "配置文件是重解析点；为避免替换到意外目标，已停止：$ConfigPath"
}
if ($configItem.Length -gt 1MB) { throw "Codex 配置文件超过 1 MiB，已停止修改" }

$manifest = Get-Content -LiteralPath $ManifestPath -Raw -Encoding utf8 | ConvertFrom-Json
if ($manifest.schemaVersion -ne 1 -or $manifest.server -ne "toonflow" -or -not $manifest.enabledTools) {
  throw "MCP 工具清单结构无效或目标服务不是 toonflow"
}

$groupNames = @("read", "write", "reviewSubmission", "creatorApproval", "mediaGeneration")
if (-not $manifest.permissionGroups) { throw "MCP 工具清单缺少显式 permissionGroups" }
$groupToolList = @()
foreach ($groupName in $groupNames) {
  $groupValue = $manifest.permissionGroups.$groupName
  if ($null -eq $groupValue -or $groupValue -is [string]) { throw "permissionGroups.$groupName 必须是工具名称数组" }
  $groupTools = @($groupValue)
  $invalidGroupTools = @($groupTools | Where-Object { $_ -isnot [string] -or $_ -notmatch "^[A-Za-z][A-Za-z0-9]*$" })
  if ($invalidGroupTools.Count -gt 0) { throw "permissionGroups.$groupName 只能包含明确工具名称" }
  $groupToolList += $groupTools
}
if (@($groupToolList | Sort-Object -Unique).Count -ne $groupToolList.Count) {
  throw "一个 MCP 工具只能归属一个权限组"
}
if (@($manifest.permissionGroups.creatorApproval).Count -gt 0) {
  throw "MCP 白名单不得开放创作者审批权限"
}
$allowedMediaGenerationTools = @("nativeGptImage")
if (@(Compare-Object -ReferenceObject $allowedMediaGenerationTools -DifferenceObject @($manifest.permissionGroups.mediaGeneration | Sort-Object)).Count -gt 0) {
  throw "mediaGeneration 仅能开放受限工具 nativeGptImage"
}
if (@($manifest.permissionGroups.reviewSubmission).Count -ne 1 -or $manifest.permissionGroups.reviewSubmission[0] -ne "submitDramaReview") {
  throw "reviewSubmission 仅能开放 submitDramaReview"
}

$tools = @($manifest.enabledTools)
$invalidTools = @($tools | Where-Object { $_ -isnot [string] -or $_ -notmatch "^[A-Za-z][A-Za-z0-9]*$" })
if ($tools.Count -eq 0 -or $invalidTools.Count -gt 0) {
  throw "工具清单必须是非空的明确工具名称列表，不接受通配符或非工具名称"
}
if ($tools.Count -ne @($tools | Sort-Object -Unique).Count) {
  throw "工具清单包含重复项，请先修正版本库中的 toonflowMcpTools.json"
}
$groupToolSet = @($groupToolList | Sort-Object)
$enabledToolSet = @($tools | Sort-Object)
if (@(Compare-Object -ReferenceObject $groupToolSet -DifferenceObject $enabledToolSet).Count -gt 0) {
  throw "enabledTools 必须与 permissionGroups 的工具并集完全一致"
}

$toolArray = ConvertTo-Json -InputObject $tools -Compress
$utf8 = [System.Text.UTF8Encoding]::new($false, $true)
$resolvedConfigPath = (Resolve-Path -LiteralPath $ConfigPath).Path
$originalBytes = [System.IO.File]::ReadAllBytes($resolvedConfigPath)
$hasUtf8Bom = $originalBytes.Length -ge 3 -and $originalBytes[0] -eq 0xEF -and $originalBytes[1] -eq 0xBB -and $originalBytes[2] -eq 0xBF
$writeEncoding = [System.Text.UTF8Encoding]::new($hasUtf8Bom, $true)
$configuration = [System.IO.File]::ReadAllText($resolvedConfigPath, $utf8)
$sectionPattern = '(?m)^\[mcp_servers\.toonflow\][ \t]*(?:#.*)?$'
$sections = [regex]::Matches($configuration, $sectionPattern)
if ($sections.Count -eq 0) {
  throw "Codex 配置中没有 [mcp_servers.toonflow]。请先从 Toonflow 设置 → MCP 添加其 stdio 配置；本脚本不会猜测本机命令、容器名或 runtime 路径。"
}
if ($sections.Count -ne 1) { throw "Codex 配置中存在多个 toonflow 服务表，已停止修改" }

$sectionHeader = $sections[0]
$sectionHeaderEnd = $sectionHeader.Index + $sectionHeader.Length
$remaining = $configuration.Substring($sectionHeaderEnd)
$nextSection = [regex]::Match($remaining, '(?m)^[ \t]*\[{1,2}[^\r\n]+\]{1,2}[ \t]*(?:#.*)?$')
$sectionLength = if ($nextSection.Success) { $nextSection.Index } else { $remaining.Length }
$sectionBody = $remaining.Substring(0, $sectionLength)
$toolEntries = [regex]::Matches($sectionBody, '(?m)^(?<indent>[ \t]*)enabled_tools[ \t]*=[ \t]*(?<value>[^\r\n]*)(?<lineEnd>\r?\n|$)')
if ($toolEntries.Count -gt 1) { throw "toonflow 服务表中有多个 enabled_tools 项，已停止修改" }

$updatedConfiguration = $null
if ($toolEntries.Count -eq 1) {
  $entry = $toolEntries[0]
  $oldValue = $entry.Groups["value"].Value
  if ($oldValue.Trim() -notmatch '^\[.*\]$' -and $oldValue.Trim() -notmatch '^\[.*\][ \t]+#.*$') {
    throw "enabled_tools 不是单行 TOML 数组；为避免误改，已停止修改"
  }
  $comment = [regex]::Match($oldValue, '[ \t]+#.*$').Value
  $oldArray = if ($comment) { $oldValue.Substring(0, $oldValue.Length - $comment.Length).Trim() } else { $oldValue.Trim() }
  if ($oldArray -eq $toolArray) {
    Write-Output "Toonflow MCP 白名单已经是当前清单（$($tools.Count) 项），配置未改变。"
    return
  }
  $replacement = "$($entry.Groups['indent'].Value)enabled_tools = $toolArray$comment$($entry.Groups['lineEnd'].Value)"
  $updatedBody = $sectionBody.Remove($entry.Index, $entry.Length).Insert($entry.Index, $replacement)
  $updatedConfiguration = $configuration.Substring(0, $sectionHeaderEnd) + $updatedBody + $remaining.Substring($sectionLength)
} else {
  $newline = if ($configuration.Contains("`r`n")) { "`r`n" } else { "`n" }
  $insertion = "$newline`tenabled_tools = $toolArray"
  if (-not $remaining.StartsWith($newline)) { $insertion += $newline }
  $updatedConfiguration = $configuration.Substring(0, $sectionHeaderEnd) + $insertion + $remaining
}

if (-not $PSCmdlet.ShouldProcess($ConfigPath, "只更新 toonflow 的 enabled_tools（$($tools.Count) 项）")) { return }

$directory = Split-Path -Parent $resolvedConfigPath
$originalAcl = Get-Acl -LiteralPath $resolvedConfigPath
$backupPath = "$resolvedConfigPath.bak.$(Get-Date -Format 'yyyyMMdd-HHmmssfff')"
$temporaryPath = Join-Path $directory (".toonflow-codex-mcp.$([guid]::NewGuid().ToString('N')).tmp")
try {
  if ([System.IO.File]::ReadAllText($resolvedConfigPath, $utf8) -ne $configuration) {
    throw "Codex 配置在检查期间发生变化；为避免覆盖新内容，已停止修改"
  }
  [System.IO.File]::WriteAllText($temporaryPath, $updatedConfiguration, $writeEncoding)
  Set-Acl -LiteralPath $temporaryPath -AclObject $originalAcl
  if ([System.IO.File]::ReadAllText($resolvedConfigPath, $utf8) -ne $configuration) {
    throw "Codex 配置在写入临时文件期间发生变化；为避免覆盖新内容，已停止修改"
  }
  [System.IO.File]::Replace($temporaryPath, $resolvedConfigPath, $backupPath)
} finally {
  if (Test-Path -LiteralPath $temporaryPath -PathType Leaf) { Remove-Item -LiteralPath $temporaryPath -Force }
}

Write-Output "已将 toonflow enabled_tools 更新为 $($tools.Count) 个明确工具。"
Write-Output "原配置备份：$backupPath"
Write-Output "脚本没有重启 Codex；请在创作者方便时重新启动 Codex Desktop 并验证工具发现。"
