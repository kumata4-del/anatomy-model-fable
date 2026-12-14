# 出典・ライセンス表記

## 3D 形状データ

**BodyParts3D** © ライフサイエンス統合データベースセンター licensed under CC 表示 4.0 国際

- 配布元：ライフサイエンス統合データベースセンター（DBCLS）／ライフサイエンス データベース アーカイブ
  https://dbarchive.biosciencedbc.jp/data/bodyparts3d/LATEST/
  （利用許諾：https://dbarchive.biosciencedbc.jp/en/bodyparts3d/lic.html ）
- ライセンス：クリエイティブ・コモンズ 表示 4.0 国際（CC BY 4.0）
  https://creativecommons.org/licenses/by/4.0/deed.ja
- 使用したデータ：BodyParts3D 4.0 版（IS-A ツリーのポリゴンデータ）、および 4.0 版にない部位について 3.0 版のポリゴンデータ

### このアプリでの改変

`app/data/meshes/` に収録している形状は、上記のデータを次のように加工したものです。

- 部位ごとに要素ファイルをまとめ、ポリゴン数を削減（簡略化）し、座標を 16 bit に量子化して圧縮した
- 座標系を変換した（単位 mm → m、上方向を Y 軸に、足底を原点の高さに）
- 3.0 版にしかない部位（肺葉、咀嚼筋・表情筋の一部、腹壁の筋、広背筋 など）を、4.0 版の体格に合うように位置と形を変形して追加した。腹壁の筋は外腹斜筋の内側に収まるよう深さを補正した
- 同じ形状が重複して収録されている要素、別の構造の形状が割り当てられていた要素を除外した
- 左右の表記が入れ替わっていた一部の部位（短母指屈筋 深頭、中咽頭収縮筋、上行腰静脈、上丘腕）の左右を修正した
- 肝区域の一部（S7・S8）の要素の割り当てを修正した
- 部位に日本語名・よみがなを付け、解説カードに対応づけた

これらの改変による誤りの責任は、このアプリの作成者にあります。BodyParts3D の提供元が、このアプリやその内容を推奨・保証しているわけではありません。

## 解説文

`content/` 以下の解説文（概要・役割・詳細・臨床との関連）は、このアプリのために書き下ろしたものです。

## ソフトウェア

`app/app.js` には、次のオープンソース ソフトウェアが含まれています。

### three.js 0.187.0

```
The MIT License

Copyright © 2010-2026 three.js authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

### three-mesh-bvh 0.10.1

MIT License — Copyright (c) 2018 Garrett Johnson
（許諾条件の全文は上記の MIT License と同じです）

### meshoptimizer 1.3.0

MIT License — Copyright (c) 2016-2026 Arseny Kapoulkine
（許諾条件の全文は上記の MIT License と同じです）
