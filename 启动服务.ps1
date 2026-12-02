# ============================================================
#  文档翻页阅读器 · 本地启动器
#  作用：在本机起一个只读的静态服务，用浏览器打开阅读器。
#  好处：PDF 可以启用 Web Worker，大文件解析更快；也能避免
#        个别浏览器对 file:// 的本地文件限制。
#  关闭方式：直接关闭这个黑色命令行窗口即可。
# ============================================================

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

$root = Split-Path -Parent $MyInvocation.MyCommand.Definition
$rootFull = (Resolve-Path -LiteralPath $root).Path
$port = 8123

# 找一个可用端口
$listener = $null
foreach ($p in 8123..8140) {
  try {
    $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $p)
    $listener.Start()
    $port = $p
    break
  } catch { $listener = $null }
}
if (-not $listener) { Write-Host '端口 8123-8140 都被占用，请关闭占用程序后重试。'; Read-Host '按回车退出'; exit 1 }

$url = "http://127.0.0.1:$port/index.html"
Write-Host ''
Write-Host '  文档翻页阅读器已启动' -ForegroundColor Cyan
Write-Host "  地址：$url" -ForegroundColor Gray
Write-Host '  关闭本窗口即可停止服务。' -ForegroundColor DarkGray
Write-Host ''

Start-Process $url

$mime = @{
  '.html' = 'text/html; charset=utf-8'
  '.htm'  = 'text/html; charset=utf-8'
  '.css'  = 'text/css; charset=utf-8'
  '.js'   = 'application/javascript; charset=utf-8'
  '.mjs'  = 'application/javascript; charset=utf-8'
  '.json' = 'application/json; charset=utf-8'
  '.pdf'  = 'application/pdf'
  '.docx' = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  '.png'  = 'image/png'
  '.jpg'  = 'image/jpeg'
  '.jpeg' = 'image/jpeg'
  '.svg'  = 'image/svg+xml'
  '.ico'  = 'image/x-icon'
  '.woff' = 'font/woff'
  '.woff2' = 'font/woff2'
  '.ttf'  = 'font/ttf'
  '.txt'  = 'text/plain; charset=utf-8'
}

function Send-Bytes($stream, [int]$code, [string]$status, [string]$ctype, [byte[]]$body, [bool]$headOnly) {
  $head = "HTTP/1.1 $code $status`r`nContent-Type: $ctype`r`nContent-Length: $($body.Length)`r`nCache-Control: no-cache`r`nConnection: close`r`n`r`n"
  $hb = [System.Text.Encoding]::ASCII.GetBytes($head)
  $stream.Write($hb, 0, $hb.Length)
  if (-not $headOnly -and $body.Length -gt 0) { $stream.Write($body, 0, $body.Length) }
  $stream.Flush()
}

while ($true) {
  $client = $null
  try {
    $client = $listener.AcceptTcpClient()
    $client.ReceiveTimeout = 3000
    $stream = $client.GetStream()

    # 读取请求行
    $buf = New-Object byte[] 8192
    $read = 0
    $sb = New-Object System.Text.StringBuilder
    while ($true) {
      $n = $stream.Read($buf, 0, $buf.Length)
      if ($n -le 0) { break }
      [void]$sb.Append([System.Text.Encoding]::ASCII.GetString($buf, 0, $n))
      if ($sb.ToString().Contains("`r`n")) { break }
      if ($sb.Length -gt 16384) { break }
    }
    $raw = $sb.ToString()
    $line = ($raw -split "`r`n")[0]
    if (-not $line) { $client.Close(); continue }

    $parts = $line -split ' '
    $method = $parts[0]
    $target = if ($parts.Length -ge 2) { $parts[1] } else { '/' }
    $headOnly = ($method -eq 'HEAD')

    $pathOnly = ($target -split '\?')[0]
    $pathOnly = [System.Uri]::UnescapeDataString($pathOnly)
    if ($pathOnly -eq '/' -or $pathOnly -eq '') { $pathOnly = '/index.html' }

    $rel = $pathOnly.TrimStart('/').Replace('/', '\')
    $full = [System.IO.Path]::GetFullPath((Join-Path $rootFull $rel))

    if (-not $full.StartsWith($rootFull, [System.StringComparison]::OrdinalIgnoreCase)) {
      Send-Bytes $stream 403 'Forbidden' 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('403')) $headOnly
    } elseif (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
      Send-Bytes $stream 404 'Not Found' 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('404 Not Found')) $headOnly
    } else {
      $ext = [System.IO.Path]::GetExtension($full).ToLower()
      $ct = if ($mime.ContainsKey($ext)) { $mime[$ext] } else { 'application/octet-stream' }
      $bytes = [System.IO.File]::ReadAllBytes($full)
      Send-Bytes $stream 200 'OK' $ct $bytes $headOnly
    }
  } catch {
    # 忽略单个请求的异常，继续服务
  } finally {
    if ($client) { try { $client.Close() } catch { } }
  }
}
