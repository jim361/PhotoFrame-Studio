<p align="right"><a href="README.md">한국어</a> &nbsp;·&nbsp; <a href="README.en.md">English</a> &nbsp;·&nbsp; <strong>日本語</strong></p>

# PhotoFrame Studio 1.0.0

フィルムのスキャン画像やデジタル写真を整え、撮影情報をフレームに添える Windows 用写真編集ソフト。

<p align="center">
  <a href="docs/assets/readme/skytree-cover.jpg"><img src="docs/assets/readme/skytree-cover.jpg" width="31.36%" alt="東京スカイツリーの上の青空に TOKYO と大きく記した雑誌の表紙"></a>
  <a href="docs/assets/readme/crossing-bar.jpg"><img src="docs/assets/readme/crossing-bar.jpg" width="28.73%" alt="イチョウ並木の写真の下に撮影情報とカラーパレットを配置"></a>
  <a href="docs/assets/readme/tower-band.jpg"><img src="docs/assets/readme/tower-band.jpg" width="37.91%" alt="東京タワーの赤い光に合わせた縦帯"></a>
</p>
<p align="center"><strong>Tokyo on film</strong> &nbsp; / &nbsp; 雑誌の表紙・情報バー・縦帯</p>

**[Windows x64 インストーラー · 署名なし](https://github.com/jim361/PhotoFrame-Studio/releases/download/release-1.0.0/PhotoFrame-Studio-1.0.0-x64-setup.exe)** · [ブラウザでフレームを編集](https://jim361.github.io/PhotoFrame-Web/ "PhotoFrame Web") · [フレーム配置の実装](apps/editor/src/frame-ui/solverCanvas.ts) · [検証記録](docs/WINDOWS_DESKTOP.md)

## 数本のフィルムから選んだ写真をまとめて仕上げる

- **写真ごとに調整** · トリミング、2点を指定しての水平補正、ルックの強さの調整
- **フィルムごとに設定** · カメラ、レンズ、フィルムの組み合わせをプリセットに保存し、選んだ写真に一括適用
- **一括書き出し** · 写真ごとに選んだフレームを保ったまま JPEG または PNG で保存
- **原本の保持** · 画像処理は PC 内で完結。編集内容は元の画像と別に保存

[![Windows 版 Studio で夜の商店街のフレームを比較し、アイボリーの縁取りを調整する画面](docs/assets/readme/studio-frames.png)](docs/assets/readme/studio-frames.png)

**東京で撮影した5枚** · 5種類のフレーム · 長辺1,600 px の JPEG

<p align="center">
  <a href="docs/assets/readme/sunset-blur.jpg"><img src="docs/assets/readme/sunset-blur.jpg" width="51%" alt="夕暮れの街の色をぼかして背景に広げたフレーム"></a>
  <a href="docs/assets/readme/shops-ivory.jpg"><img src="docs/assets/readme/shops-ivory.jpg" width="47.38%" alt="赤い柱が並ぶ夜の商店街を囲むアイボリーの縁取り"></a>
</p>
<p align="center">背景ぼかし・アイボリーの縁取り</p>

## 自分のロゴを使う

- Windows 版の **표시 → 글·로고 → 로고 폴더 열기** でロゴフォルダーを開く
- 使用許可のある画像を `メーカー名.png` として保存し、**새로고침** で再読み込み
- 撮影情報から自動選択、または一覧から直接選択。画像がない場合も写真と撮影情報を書き出し可能。[登録方法](docs/LOGOS.md)

## ほこり・傷の除去

- **自動検出** · フィルムのスキャン画像から点状のほこりと線状の傷・繊維を分けて検出
- **等倍比較** · 元画像と修復プレビューの同じ箇所を左右に並べ、承認した候補だけを適用

[![空に写った白い線を元画像と修復候補で等倍比較する画面](docs/assets/readme/studio-comparison.png)](docs/assets/readme/studio-comparison.png)

<p align="center">東京スカイツリーの上に写った白い線。左は元画像、右は修復プレビュー。表紙の写真には修復を適用していません。</p>

<details>
<summary><strong>実装メモ · 等倍比較時のアプリのプライベートメモリ使用量をピーク時で14%削減</strong></summary>

- **修復品質** · 周辺画素の参照範囲を変えず、LightCraft で写真全体を処理
- **メモリ管理** · 大きなプレビューは 4 MiB ずつ転送し、元画像と異なる 128×128 ピクセルのタイルだけを別途保持
- **例外処理** · 変更のあるタイルが画像全体の25%を超える場合は処理結果全体を保持

| Windows アプリのプライベートメモリ | 0.1.87 | 0.1.88 |
| --- | ---: | ---: |
| 計測中の最大値 | 2,092 MiB | 1,798 MiB |
| 候補を除外して戻るとき | 1,987 MiB | 543 MiB |
| 次の候補に移るとき | 1,629 MiB | 1,708 MiB |

- 同じ PC で両バージョンとも写真4枚を各5回確認。
- 下の2行は約3,000万画素の写真で各操作の最大値を計測した際の中央値。次の候補に移るときは使用量が増加。
- ドラッグや候補の切り替えを含む6つの状態で、両バージョンの比較画像がピクセル単位で一致。

[比較画面](apps/editor/src/DustComparison.tsx) · [タイルの管理](apps/editor/src/dustTiles.ts)

</details>

## 技術構成

- **編集画面** · React · TypeScript
- **Windows アプリ** · Tauri 2 · WebView2
- **画像処理** · LightCraft 0.24.0 · Rust · WebAssembly

[撮影情報プリセット](apps/editor/src/frame-ui/capturePresets.ts) · [3D LUT 処理](docs/CODE_WALKTHROUGH.md) · [ビルド手順](docs/RELEASE_BASELINE.md) · [サードパーティに関する表記](THIRD_PARTY_NOTICES.md)

[使い方と技術資料（韓国語）](docs/STUDIO_GUIDE.md)

Photography · y_stone02
