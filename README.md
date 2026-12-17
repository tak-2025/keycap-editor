# Keycap Editor

キーボードのキーキャップを作る、ブラウザだけで動くツールです。形を決め、刻印を入れ、3D プレビューで確かめて、3D プリンター用のデータを書き出せます。

公開 URL: https://tak-2025.github.io/keycap-editor/

使い方: 上の URL を開くだけです。インストールもサーバーも要りません (データは自分のブラウザの中だけで処理されます)。

## ライセンス

このリポジトリの自作部分は MIT License です (`LICENSE`)。使っている第三者の物は次のとおりです。

| 名前 | ライセンス | 場所 |
|---|---|---|
| three.js (Copyright (c) 2010-2024 three.js authors) | MIT | `vendor/three/` |
| opentype.js (Copyright (c) 2020 Frederik De Bleser) | MIT | `vendor/opentype.js/` |
| fflate (Copyright (c) 2026 Arjun Barrett) | MIT | `vendor/fflate/` |
| manifold-3d (Manifold Authors) | Apache-2.0 | `vendor/manifold-3d/` |
| zmk-studio-messages の proto 定義 (ZMK Project Contributors, https://github.com/zmkfirmware/zmk-studio-messages) | MIT | `js/features/zmk-studio/proto.js` |

Noto Sans JP (画面の文字) は、表示のときに Google Fonts から読み込みます (SIL OFL 1.1)。

### 刻印用のフォント

`assets/fonts/` に同梱しています。

- DejaVu Sans (2.37): Bitstream Vera License (`assets/fonts/LICENSE-DejaVu.txt`)
- BIZ UDゴシック (Version 1.05): SIL OFL 1.1 (`assets/fonts/OFL-biz_udgothic.txt`)
- Didact Gothic (Version 2.101): SIL OFL 1.1 (`assets/fonts/OFL-didact_gothic.txt`)
- Archivo Black (Version 1.006): SIL OFL 1.1 (`assets/fonts/OFL-archivo_black.txt`)
- Varela Round (Version 3.010; ttfautohint (v1.8.4.7-5d5b)): SIL OFL 1.1 (`assets/fonts/OFL-varela_round.txt`)
- Share Tech Mono (Version 1.003): SIL OFL 1.1 (`assets/fonts/OFL-share_tech_mono.txt`)
- Press Start 2P (Version 3.000): SIL OFL 1.1 (`assets/fonts/OFL-press_start_2p.txt`)
- Allerta Stencil (Version 1.02 ): SIL OFL 1.1 (`assets/fonts/OFL-allerta_stencil.txt`)
- Orbitron (Version 2.001): SIL OFL 1.1 (`assets/fonts/OFL-orbitron.txt`)
- Gloria Hallelujah (Version 1.004 2010): SIL OFL 1.1 (`assets/fonts/OFL-gloria_hallelujah.txt`)
- Lilita One (Version 1.002): SIL OFL 1.1 (`assets/fonts/OFL-lilita_one.txt`)
- DotGothic16 (Version 1.100): SIL OFL 1.1 (`assets/fonts/OFL-dotgothic16.txt`)
- Zen Maru Gothic (Version 1.002): SIL OFL 1.1 (`assets/fonts/OFL-zen_maru_gothic.txt`)
- Yusei Magic (Version 1.200): SIL OFL 1.1 (`assets/fonts/OFL-yusei_magic.txt`)
- Dela Gothic One (Version 1.005): SIL OFL 1.1 (`assets/fonts/OFL-dela_gothic_one.txt`)
- Electroharmonix (Version 4.001): CC0 1.0 (`assets/fonts/LICENSE-Typodermic-CC0.txt`)
- Noto Sans Symbols 2 (Version 2.008; ttfautohint (v1.8.4.7-5d5b)): SIL OFL 1.1 (`assets/fonts/OFL-notosanssymbols2.txt`)
- Noto Sans Symbols (Version 2.003): SIL OFL 1.1 (`assets/fonts/OFL-notosanssymbols.txt`)
