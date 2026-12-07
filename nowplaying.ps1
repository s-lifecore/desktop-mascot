# 今流れている曲名を Windows のメディア情報から取り出して、1行ずつJSONで出力する
# （音量ボタンを押したときに出る、曲名つきのパネルと同じ情報）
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

$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$managerType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]
$propsType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties]
$manager = Await ($managerType::RequestAsync()) $managerType

$last = ''
while ($true) {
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
  Start-Sleep -Milliseconds 1500
}
