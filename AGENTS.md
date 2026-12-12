# AGENTS.md

AI エージェント（Claude Code・Codex・Copilot・Cursor など）向けの説明です。人向けの説明は `README.md` にあります。

## このアプリについて

Windows のデスクトップにミニキャラを常駐させる Electron アプリです。キャラは曲に合わせて口パクし、まばたきや表情の変化もします。

- 透明・枠なし・常に最前面のウィンドウに、キャラを canvas で描きます。
- キャラの透明な部分はクリックが下のウィンドウに抜けます。`setIgnoreMouseEvents(true, {forward:true})` と、画素のアルファ値による当たり判定を組み合わせています。
- 曲は Web Audio で解析して口を動かします。「一緒に聴くモード」では PC で流れている音（Spotify・YouTube など）をループバックで拾います。
- キャラは 3 種類です。PNG 画像、VRM（3D）、Live2D Cubism 4（2D）。
- 配布は exe（NSIS）です。electron-updater と GitHub Releases で自動アップデートします。

## ファイル構成

| ファイル | 役割 |
| --- | --- |
| `main.js` | メインプロセス。ウィンドウ、右クリックメニュー、タスクトレイ、キャラ選択（日替わり・固定）、拡大縮小、曲の読み込み、操作用 HTTP サーバー（127.0.0.1:47800）、`mascot://` プロトコル、自動アップデート |
| `preload.js` | 画面側への橋渡し（contextBridge で `window.desk` を公開） |
| `renderer.js` | 描画、まばたき・口パク・表情・揺れ、音の解析、マウス操作、VRM / Live2D の切り替え |
| `index.html` | 画面。CSP がここにある |
| `setup.html` / `setup.js` / `setup-preload.js` | 自分のキャラ（画像）を追加する設定画面。背景の切り抜きと、目・口の位置指定 |
| `picker.html` / `picker.js` / `picker-preload.js` | 画像の一覧からキャラを選ぶ画面。一覧のデータは `main.js` の `pickerData()`、分け方はメニューと同じ `groupCharacters()` |
| `i18n.js` / `i18n-renderer.js` / `locales/*.json` | 多言語対応（日本語・English・简体中文・한국어）。メイン側は `tr('キー')`、画面側は `t('キー')` と `data-i18n` などの属性で文言を出す。足りないキーは英語 → 日本語の順で探す。組み込みキャラの名前は `names` と `t.char()` で訳す |
| 時間でひとこと | `main.js` の `COMMENT_SLOTS`（時間帯）と `sayComment()`。文言は `locales/*.json` の `comment.greet.*`・`comment.hour.*`・`comment.back`（**配列**で、何通りか入れる。`{h}` は時）。画面側は `onComment` で受けて吹き出しにする |
| `housekeeping.js` | キャッシュ・クラッシュの記録・入れ終わったアップデート・使われていない自分のキャラのファイルの片付け。`main.js` の `tidyUp()` が起動時と1日1回呼ぶ。起動直後の `cleanAtStartup()` は、二重起動の確認が済んでから（GPU が動き出す前に）呼ぶ |
| `src/vrm-view.js` / `src/live2d-view.js` | VRM・Live2D 表示部品のソース |
| `vendor/*.js` | `src/` を esbuild でまとめたもの。**画面はこちらを読む** |
| `player.js` | ターミナルから曲を流すプレイヤー（操作用サーバーを呼ぶ） |
| `nowplaying.ps1` | Windows のメディア操作（SMTC）で、今流れている曲名を JSON で出す。標準入力に `toggle` / `play` / `pause` / `next` / `prev` / `refresh` を1行ずつ書くと曲を操作し、`{"result":…,"ok":…}` を返す。アプリの起動中はずっと動かしておく（一緒に聴くモードとは関係なく）。標準入力が閉じたら終わる。exe 版では asar の外に出している（`asarUnpack`） |
| `fullscreen.ps1` | 前に出ているウィンドウを調べて `presentation`（プレゼン中。どのモニターでも）・`full`（キャラと同じモニターのそのほかの全画面）・`0` を出す。`main.js` の `startFullscreenWatch()` が起動し、`settings.hideDuring` でオンになっている種類のときだけキャラを隠す。これも `asarUnpack` に入れている |
| `characters/characters.json` | 組み込みキャラの一覧と、目・口の位置などの設定。`label` は「グループ名＋番号」（例：`おしゃれな女の子4`）、`kind` は `girl` / `boy` / `animal`。種類の並びと表示名は `main.js` の `CHARACTER_KINDS` |
| `characters/*.png`・`characters/more/*.png`・`characters/boys/*.png`・`characters/music/*.png` | キャラ画像（`boys/` は男の子、`music/` はヘッドホンの子たち。女の子も男の子もいる） |
| `songs/` | 曲。リポジトリにはテスト用のハミングだけを入れる |
| `assets/tray.ico` / `assets/tray.png` | タスクトレイのアイコン（Windows は .ico、それ以外は .png） |
| `.github/workflows/release.yml` | `v*` タグの push で exe を作り、Releases に公開する |

## コマンド

```bash
npm ci                 # 依存を入れる
npm start              # 起動（開発用）
npm run build:vendor   # src/ を変えたら必ず実行して vendor/ を作り直す
npm run dist           # 手元で exe を作る（dist/ にできる。Windows で実行）
```

アップデートの「！」表示は、開発中でも `MASCOT_FAKE_UPDATE=0.9.9 npm start`（PowerShell なら `$env:MASCOT_FAKE_UPDATE="0.9.9"; npm start`）で試せます。

テストの仕組みはまだありません。変更したら `npm start` で起動し、実際の動きを確認してください。Linux で確認する場合は xvfb を使い、WebGL を動かすために `--use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist` を付けます。

## 設計上の約束（壊しやすいところ）

- **ウィンドウの大きさは常に最大サイズのまま**です。拡大縮小は画面側（`renderer.js` の `zoom`、バネで滑らかに動かす）だけで行います。
- **ドラッグ移動では `setBounds` に固定のサイズを渡します**。`setPosition` を使うと、Windows の表示倍率によって大きさが戻ってしまう不具合が出ます。`resize` 時に大きさを戻す処理も外さないでください。
- 描画の大きさは `base.w`（ウィンドウの基準幅）をもとに計算します。`canvas.width` をもとにすると、拡大縮小と二重にかかります。
- 画面側で読み込めるのは、`index.html` の CSP で許可したものだけです。ユーザーのファイル（自分のキャラ、VRM、Live2D、Cubism Core）は `mascot://custom/...`・`mascot://core/...` で配信しています。`file://` は使いません。
- `mascot://` は `userData` 配下の決まったフォルダの中だけを返します（パスの外に出ないか確認している）。この確認は外さないでください。
- VRM と Live2D の表示部品は、どちらも同じ形の API を持ちます。`load(url)`・`update(state, dt)`・`hit(x, y, dpr)`・`headPoint()`・`dispose()` です。新しい形式を足すときも同じ形にそろえてください。
- **省電力**：隠れているあいだ（`power.paused`）は `frame()` が何もせず、AudioContext と「一緒に聴くモード」の録音も止めます（自分の曲が流れているときは音を止めないよう AudioContext はそのまま）。曲がないときは描く回数を `IDLE_FPS`（電池は `BATTERY_IDLE_FPS`）に減らします。**動きの計算（バネ）は1フレームごとに進む作りなので、毎フレーム計算して、描くのだけを間引いています**（描かないフレームは `skipCtx` に描く）。`frame()` を間引いて呼ぶように変えると、動きが遅くなるので注意してください。
- 隠れる理由は2つあります。自分で「隠す」を選んだとき（`userHidden`）と、全画面のとき（`hiddenByFullscreen`）です。全画面が終わって出すのは後者のときだけで、自分で隠したときは出しません。
- **ためない**：キャッシュの片付けは `housekeeping.js` に集めています。新しく何かを保存するときは、要らなくなったら消す仕組みも一緒に作ってください（設定・自分のキャラ・Cubism Core・曲は消さない）。キャラを切り替えたら前の絵（`ImageBitmap` は `close()`、Live2D はテクスチャごと `destroy`）を手放します。裏で動かす PowerShell は、アプリが終わったら自分も終わるように作ります（`nowplaying.ps1` は標準入力が閉じたら、`fullscreen.ps1` はアプリのプロセスがなくなったら終わる）。
- 二重起動はしません（single instance lock）。2 つ目を起動すると、すでに出ている子が跳ねて知らせます。
- 曲の置き場所は、exe 版では `%APPDATA%\DesktopMascot\songs`（`userData`）、開発中はリポジトリの `songs/` です。ドキュメントは OneDrive と同期されることが多いので使いません。起動時にフォルダを作らないでください（「songs フォルダを開く」を押したときだけ作ります）。同梱のテスト曲はコピーせず、アプリの中から直接読みます。

## 守ること

- **Live2D Cubism Core（`live2dcubismcore*.js`）をリポジトリや exe に入れないでください。** Live2D 社のライセンスの都合で、ユーザーが自分でダウンロードしたものをアプリから読み込む形にしています（`main.js` の `ensureCubismCore`）。
- **既存の作品のキャラクター（アニメ・ゲームなど）の画像を追加しないでください。** 組み込みキャラはオリジナルだけです。
- キャラ画像を足すときは、既存の作品に似ていないか、ブランドのロゴ（靴・服・帽子など）や、作った道具の透かし・署名が入っていないかを確かめてください。目を閉じている・ウインク・メガネの子は、まばたきの絵がずれるので「揺れのみ」（`eyes` を書かない）にします。
- 権利のある曲をリポジトリに入れないでください（`.gitignore` でテスト用のハミング以外は除いています）。
- `dist/`（手元で作った exe）はコミットしません。exe は GitHub Actions が作って Releases に置きます。
- `npm audit fix --force` は使わないでください。依存の大きな版が勝手に変わり、Live2D の表示が壊れます。重大な脆弱性への対処は `package.json` の `overrides` で行っています。
- README・コメントは日本語です。ユーザー向けの言葉はやさしく短く書いてください。
- **ユーザーに見える文言（メニュー・吹き出し・確認の画面・設定画面）は、コードに直接書かないでください。** `locales/` の**すべての言語**に同じキーを足して、`tr()`（メイン）や `t()`（画面）で出します。開発者向けのログ（`console.*`）と HTTP のエラーは日本語のままで大丈夫です。

## 新しい版を出す手順

1. `package.json` の `version` を上げます。`npm install --package-lock-only` を実行して、`package-lock.json` の版もそろえます。
2. commit して push します。
3. 同じ番号のタグを push します（例：`git tag v0.4.2 && git push origin v0.4.2`）。
4. GitHub Actions が下書きのリリースを作り、exe・`latest.yml`・`.blockmap` を置いてから公開します。公開されると、インストール済みのアプリが自動で見つけて更新します。

タグの番号と `package.json` の `version` は必ずそろえてください。ずれていると、自動アップデートが正しく動きません。
