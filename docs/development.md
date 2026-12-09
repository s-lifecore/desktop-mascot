# 開発環境とコード構成

## 開発環境

Windows と Node.js の LTS 版を使います。リポジトリのルートで依存関係を入れ、アプリを起動します。

```powershell
npm ci
npm start
```

曲を追加して再生する場合は `songs/` に音声ファイルを置きます。ターミナルから操作するプレイヤーは、アプリを起動した状態で別のターミナルから実行します。

```powershell
npm run player
```

`src/` の VRM / Live2D 表示部品を変更した場合は、配布画面が読み込む `vendor/` も更新します。Windows 用 exe は `npm run dist` で作成できます。

```powershell
npm run build:vendor
npm run dist
```

テストの仕組みはありません。変更したら Windows でアプリを起動して、該当機能を確認してください。

## 主なファイル

| ファイル | 役割 |
| --- | --- |
| `main.js` | Electron メインプロセス、ウィンドウ、メニュー、曲、更新、ローカル操作 API |
| `preload.js` | メインプロセスと画面の安全な橋渡し |
| `renderer.js` | キャラクターの描画、音の解析、アニメーション、操作 |
| `index.html` | メイン画面と Content Security Policy |
| `setup.*` / `picker.*` | キャラクターの追加・選択画面 |
| `i18n.js` / `i18n-renderer.js` / `locales/` | アプリ内の多言語表示 |
| `housekeeping.js` | キャッシュや一時ファイルの整理 |
| `src/` / `vendor/` | VRM・Live2D 表示部品のソースと配布用 bundle |
| `characters/` | 組み込みキャラクターの画像と一覧 |
| `.github/workflows/release.yml` | タグ push を受けて Windows 版をビルド・公開 |

設計上の制約、セキュリティ上の注意、画像の権利確認など、変更時に守るルールは [`AGENTS.md`](../AGENTS.md) を参照してください。

## 実装時の注意

- `src/` を編集したら必ず `npm run build:vendor` を実行して `vendor/` を同期します。
- ユーザーに表示する文章はコードに直接書かず、`locales/` の4言語すべてにキーを追加します。
- 時間でひとことの文言は `locales/*.json` の `comment.*` に配列で入っています。時間帯の区切りは `main.js` の `COMMENT_SLOTS` です。
- 新しいファイルやキャッシュを保存する場合は、不要になったときの整理方法も用意します。
- `dist/` の exe はコミットしません。配布物は GitHub Actions が作ります。
