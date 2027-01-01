---
id: settings
title: 設定の概要
summary: 盤、分析と棋譜、レパートリーの練習、AI、一般、サウンド、ショートカット、ファイルとフォルダー、詳細の各設定を探して検索します。
source: 302a9abd213fd561
---

[[page:settings]]（{{label:SideBar.Settings}}）は、アプリケーションメニューから開きます（macOS では Cmd+, でも開けます）。[[page:settings]] の上部にある「{{label:Common.Search}}」バーで、すべての設定をタイトル、説明、グループ、キーワードで絞り込めます。Escape を押すと検索が消えます。

設定は、サイドバーの「チェス」と「アプリ」の 2 つのグループに分かれています。

チェス:
- [[settings-category:board]]（{{label:Settings.Board}}）: 盤の見た目と駒の動かし方です。[[setting:board-image]]、[[setting:board-wood-texture]]、[[setting:piece-set]]、[[setting:piece-size]]、[[setting:coordinates]]、[[setting:board-border]]、[[setting:board-border-color]]、[[setting:animation-speed]]、[[setting:piece-dest]]、[[setting:move-highlight]]、[[setting:move-highlight-color]]、[[setting:move-highlight-opacity]]、[[setting:move-method]]、[[setting:text-input]]、[[setting:auto-promote]]、[[setting:flip-board-after-move]]、[[setting:arrows]]、[[setting:variation-arrows]]、[[setting:snap-arrows]]、[[setting:consecutive-arrows]]、[[setting:erase-drawables]] があります。
- [[settings-category:analysis]]（{{label:Settings.Analysis}}）: 棋譜、移動操作、パネルの配置、自動保存を設定します。[[setting:move-notation]]、[[setting:material-display]]、[[setting:scroll-moves]]、[[setting:choose-variation]]、[[setting:preview-board]]、[[setting:hide-preview-moves]]、[[setting:default-panel-tab]]、[[setting:default-repertoire-panel-tab]]、[[setting:engine-start]]、[[setting:board-layout]]、[[setting:auto-save]] があります。対局レビューの設定もここにあります: [[setting:review-marks]]、[[setting:review-lines]]、[[setting:background-review-enabled]]、[[setting:background-review-include-older]]、[[setting:background-review-strength]]。
- [[settings-category:repertoire]]（{{label:Settings.Repertoire}}）: レパートリーのカバー率の基準と練習の予定を、[[setting:repertoire-depth]]、[[setting:practice-grading]]、[[setting:practice-new-per-session]] で設定します。
- [[settings-category:coach]]（{{label:Settings.AI}}）: コーチの AI 接続を管理し、回答に使うモデルを [[setting:coach-model]] で、コーチのローカルエンジンを [[setting:coach-engine]] で選びます。音声の設定は [[setting:coach-read-aloud]]、[[setting:coach-voice]]、[[setting:coach-voice-speed]]、[[setting:coach-voice-downloads]] です。

アプリ:
- [[settings-category:general]]（{{label:Settings.General}}）: 言語、テーマ、文字サイズ、入力の設定です。[[setting:language]]、[[setting:theme]]、[[setting:font-size]]、「{{label:Settings.Appearance.TitleBar}}」（Windows と Linux）、[[setting:spell-check]] があります。
- [[settings-category:sound]]（{{label:Settings.Sound}}）: 指し手の音量と音の種類を、[[setting:volume]] と [[setting:sound-collection]] で設定します。
- [[settings-category:keybinds]]（{{label:Settings.Keybinds}}）: キーボードショートカットを変更し、「{{label:Common.Reset}}」で元に戻し、「{{label:Settings.Drawing}}」でマウスと組み合わせる修飾キーを確認します。
- [[settings-category:directories]]（{{label:Settings.Directories}}）: 保存先のフォルダーを、[[setting:files-directory]]、[[setting:databases-directory]]、[[setting:engines-directory]]、[[setting:puzzles-directory]] で設定します。[[setting:version-history]] では、保存されたバージョンの使用容量の確認、存在しなくなったファイルのバージョンの復元や削除、またはすべてのバージョンの削除ができます。
- [[settings-category:advanced]]（{{label:Settings.Advanced}}）: [[setting:restore-open-tabs]]、[[setting:reload]]、[[setting:clear-saved-data]]、[[setting:open-logs]] などのメンテナンス機能です。
