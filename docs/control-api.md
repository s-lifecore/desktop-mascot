# ローカル操作 API

アプリ起動中は、同じ PC のプロセスから `127.0.0.1:47800` に HTTP リクエストを送って操作できます。外部ネットワークには公開しません。ターミナルプレイヤー `player.js` もこの API を使います。

```powershell
curl.exe http://127.0.0.1:47800/songs
curl.exe -X POST "http://127.0.0.1:47800/play?song=テスト"
curl.exe -X POST http://127.0.0.1:47800/stop
curl.exe -X POST "http://127.0.0.1:47800/character?name=bob"
curl.exe -X POST "http://127.0.0.1:47800/character?name=random"
curl.exe -X POST "http://127.0.0.1:47800/character?name=daily"
curl.exe -X POST "http://127.0.0.1:47800/listen?on=1"
curl.exe -X POST "http://127.0.0.1:47800/media?cmd=toggle"
curl.exe -X POST "http://127.0.0.1:47800/media?cmd=next"
```

- `/songs` は曲一覧を返します。
- `/play?song=...` は曲名の一部で再生する曲を選べます。
- `/stop` はアプリ内で再生中の曲を止めます。
- `/character?name=...` はキャラクターを選びます。`random` と `daily` も指定できます。
- `/listen?on=1` は PC 音声への反応をオンにします。`on=0` でオフにします。
- `/media?cmd=...` は PC で流れている曲に `toggle` / `play` / `pause` / `next` / `prev` を送ります。

たとえば音声認識や別のローカルツールとつなぎ、「〇〇を歌って」という指示から曲名を検索して再生できます。ポートを変更する場合は `main.js` と `player.js` の値をそろえてください。
