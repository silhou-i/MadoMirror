# MadoMirror

スマホ・タブレット・パソコンの画面を、同じWi-Fiの中でミラーリングするソフトです。広告、透かし、時間制限、アカウント登録はありません。映像はインターネットを通りません。

## できること

| 送る側 ＼ 映す先 | Windows | Mac | テレビ・スマホ・タブレット |
| --- | --- | --- | --- |
| iPhone・iPad | ○ アプリ不要 | Macに元からあるAirPlay受信を使う | ○ Windowsを経由してブラウザで見る |
| Android 8以降 | ○ | ○ | ○ パソコンを経由してブラウザで見る |
| Windows | ○ | ○ | ○ ブラウザで見る |
| Mac | ○ | ○ | ○ ブラウザで見る |

- 映す先か送る側のどちらかに、MadoMirrorを開いたパソコンが1台必要です。
- 複数の端末を同時に映せます。
- 音も届きます。Androidは10以降です。DRMで保護された動画や、録音を禁止しているアプリの音は送れません。
- 録画は「ビデオ」フォルダーの「MadoMirror」に保存します。録画中に端末を回転させると、そこから別のファイルになります。

## 入れ方

**Windows**: `MadoMirror-Setup-1.1.0.zip` を展開し、中の `MadoMirror-Setup-1.1.0.exe` を開きます。インストール先は「参照」で選べます。すでに入っている場合は版を調べ、古ければ更新します（設定は残ります）。署名がないため青い警告が出たら「詳細情報 → 実行」を押します。初回にファイアウォールの確認が出たら「プライベートネットワーク」を許可します。これは本体と `airplay-helper` の2回出ることがあります。

**Mac**: M1以降は `arm64`、Intelは `x64` のzipを開き、アプリを「アプリケーション」に移します。最初は開けないので、「システム設定 → プライバシーとセキュリティ」の「このまま開く」を押します。画面を送るときは、同じ場所の「画面収録」で許可します。

**Android**: パソコンのMadoMirrorに出るQRコードをカメラで読み取り、開いたページからアプリを入れます。

## 使い方

1. パソコンでMadoMirrorを開きます。
2. 端末をつなぎます。
   - **iPhone・iPad**: コントロールセンターの「画面ミラーリング」でパソコンの名前を選びます。
   - **Android**: QRコードを読み取り、「アプリで送る」を押します。2回目からはアプリを開くだけです。
   - **別のパソコン**: そのパソコンのMadoMirrorで「このパソコンの画面を送る」を押し、送り先を選びます。
   - **テレビで見る**: テレビのブラウザでアドレスを開き、6桁の番号を入れます。

## つながらないとき

- 端末とパソコンが同じWi-Fiにあるか確かめます。来客用Wi-Fiや、端末どうしの通信を禁じるWi-Fiではつながりません。
- Windowsの「ネットワークとインターネット」で、Wi-Fiを「プライベートネットワーク」にします。
- 映像がカクつくときは、5GHzのWi-Fiを使うか、パソコンを有線LANにします。
- Wi-Fiが使えないとき、AndroidはUSBケーブルでつないで「USBテザリング」をオンにすると、同じ手順で使えます。パソコンの画面でネットワークを選び直してください。

## 開発

```
desktop/   Windows・Mac用アプリ（Electron）と、ブラウザ用の画面（web/）
airplay/   iPhone・iPad・Macの画面を受け取る部品（UxPlayのライブラリを使用）
android/   Android用の送信アプリ
```

- `cd desktop && npm install && npm start`
- 単体テストは `npm test`、通しのテストは `desktop/test/app-e2e.js` と `desktop/test/airplay-e2e.js`（使い方は各ファイルの先頭）
- 受信部品は、UxPlay（動作確認: `026f9ba`）に `airplay/uxplay-short-payload.patch` を当て、静的ライブラリの libplist、fdk-aac、OpenSSL 3.0 を用意して `airplay/build.sh` で作り、`desktop/build/res/airplay-win/` に置きます。
- APKは `MADO_KEYSTORE` と `MADO_KEYSTORE_PASSWORD` を設定して `gradle assembleRelease` で作り、`desktop/build/res/madomirror.apk` に置きます。鍵が変わると上書きで更新できず、入れ直しになります。

ライセンスは GPL-3.0-or-later です。使っている部品は THIRD_PARTY.md にあります。
