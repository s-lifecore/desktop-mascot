# 今流れている曲名を Windows のメディア情報から取り出して、1行ずつJSONで出力する
# （音量ボタンを押したときに出る、曲名つきのパネルと同じ情報）
# 標準入力に1行ずつ命令を書くと、その曲を操作する:
#   toggle（再生・一時停止の切り替え） / play / pause / next（次の曲） / prev（前の曲） / refresh（今の情報をもう一度出す）
# 命令の結果は {"result":"next","ok":true} のように1行で返す（操作できる曲がないときは ok:false）
# main.js から起動される。単体でも動作確認できる:
#   powershell -ExecutionPolicy Bypass -File nowplaying.ps1
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1

function Await($op, [Type]$resultType) {
  $task = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($op))
  $task.Wait(-1) | Out-Null
  return $task.Result
}

function Send($obj) {
  [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
}

$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$managerType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]
$propsType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties]
$manager = Await ($managerType::RequestAsync()) $managerType

# 命令は、止まらずに読めるように非同期で1行ずつ待つ（Console.In は待っているあいだ止まってしまうので使わない）
$stdin = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), [System.Text.Encoding]::UTF8)
$pending = $stdin.ReadLineAsync()

function RunCommand([string]$cmd) {
  $session = $manager.GetCurrentSession()
  if ($null -eq $session) { Send ([ordered]@{ result = $cmd; ok = $false }); return }
  $op = switch ($cmd) {
    'toggle' { $session.TryTogglePlayPauseAsync() }
    'play'   { $session.TryPlayAsync() }
    'pause'  { $session.TryPauseAsync() }
    'next'   { $session.TrySkipNextAsync() }
    'prev'   { $session.TrySkipPreviousAsync() }
    default  { $null }
  }
  if ($null -eq $op) { return }
  $ok = Await $op ([bool])
  Send ([ordered]@{ result = $cmd; ok = [bool]$ok })
}

$last = ''
$tick = 0
while ($true) {
  # 命令が届いていたら、すぐ実行する
  try {
    while ($pending.IsCompleted) {
      $line = $pending.Result
      if ($null -eq $line) { exit 0 } # main.js が終わった
      $cmd = $line.Trim()
      if ($cmd -eq 'refresh') { $last = '' }
      elseif ($cmd) { RunCommand $cmd; $tick = 0 } # 操作したら、すぐに曲の情報も見直す
      $pending = $stdin.ReadLineAsync()
    }
  } catch {
    $pending = $stdin.ReadLineAsync()
  }

  # 曲の情報は1.5秒ごとに見る（命令のすぐあとは早めに見る）
  if ($tick -le 0 -or $last -eq '') {
    try {
      $session = $manager.GetCurrentSession()
      if ($null -ne $session) {
        $props = Await ($session.TryGetMediaPropertiesAsync()) $propsType
        $info = [ordered]@{
          title  = $props.Title
          artist = $props.Artist
          app    = $session.SourceAppUserModelId
          status = $session.GetPlaybackInfo().PlaybackStatus.ToString()
        }
      } else {
        $info = [ordered]@{ status = 'None' }
      }
      $json = $info | ConvertTo-Json -Compress
      if ($json -ne $last) {
        [Console]::Out.WriteLine($json)
        [Console]::Out.Flush()
        $last = $json
      }
    } catch {
      # 取れないときは何もしない（次の周回で再挑戦）
    }
    $tick = 15
  }
  $tick--
  Start-Sleep -Milliseconds 100
}
