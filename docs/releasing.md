# リリース手順

このリポジトリでは、`package.json` の版と同じ名前の `v*` タグを push すると、GitHub Actions が Windows 用インストーラーを作って GitHub Releases に公開します。

## 初回のリポジトリ設定

配布先は公開 GitHub リポジトリ `s-lifecore/desktop-mascot` です。別のリポジトリに移す場合は、`package.json` の `repository` と `build.publish` の owner / repo、アップデート設定を同じ値にします。インストール済みアプリがリリースを確認できるよう、配布先は公開にしてください。

## 新しい版を公開する

1. `package.json` の `version` を更新し、`npm install --package-lock-only` で `package-lock.json` も同期します。
2. 変更をコミットして `main` に push します。
3. 同じ版番号のタグを作成して push します。

```powershell
git add -A
git commit -m "0.10.2: 変更内容"
git push
git tag v0.10.2
git push origin v0.10.2
```

タグと package の版が一致していることを必ず確認してください。タグを push すると Actions が下書きリリースを作成し、インストーラー、`.blockmap`、`latest.yml` をアップロードしてから公開します。Actions が成功し、リリースが下書きではなくなったことを確認します。

Actions の定義は [`.github/workflows/release.yml`](../.github/workflows/release.yml) にあります。
