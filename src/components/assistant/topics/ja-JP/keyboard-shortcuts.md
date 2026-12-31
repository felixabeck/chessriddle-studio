---
id: keyboard-shortcuts
title: キーボードショートカットと描画の修飾キー
summary: キーボードショートカットをグループ別の表で確認、変更、リセットし、矢印を描くときにマウスと組み合わせる修飾キーを確認します。
source: c2566ab7e3f2feba
---

すべてのキーボードショートカットは、[[page:settings]] の [[settings-category:keybinds]]（{{label:Settings.Keybinds}}）で確認、変更できます。ショートカットは見出し付きのグループに分かれています。グループ内のショートカットをクリックすると、新しいキーの組み合わせを記録できます。見出しの横の「{{label:Common.Reset}}」をクリックすると、すべて既定値に戻ります。

よく使う既定のショートカットは次のとおりです（Windows/Linux では Ctrl、macOS では Cmd を使います）。
- タブとファイル: {{label:Settings.Keybinds.Actions.NEW_TAB}}（`Ctrl/Cmd+T`）、{{label:Settings.Keybinds.Actions.NEW_ANALYSIS}}（`Ctrl/Cmd+N`）、{{label:Settings.Keybinds.Actions.PHOTO_GAME}}（`Ctrl/Cmd+Shift+P`、AI 機能が使えるとき）、{{label:Settings.Keybinds.Actions.CLOSE_TAB}}（`Ctrl/Cmd+W`）、{{label:Settings.Keybinds.Actions.OPEN_FILE}}（`Ctrl/Cmd+O`）、{{label:Settings.Keybinds.Actions.SAVE_FILE}}（`Ctrl/Cmd+S`）、{{label:Settings.Keybinds.Actions.SAVE_TO_DATABASE}}（`Ctrl/Cmd+Shift+D`）、{{label:Settings.Keybinds.Actions.COPY_PGN}}（`Ctrl/Cmd+K`）、{{label:Settings.Keybinds.Actions.PASTE_GAME}}（`Ctrl/Cmd+V`、盤にフォーカスがあるとき）、{{label:Settings.Keybinds.Actions.CYCLE_TABS}}（`Ctrl+Tab`）、{{label:Settings.Keybinds.Actions.REVERSE_CYCLE_TABS}}（`Ctrl+Shift+Tab`）。
- タブへ移動: `Ctrl+1` から `Ctrl+8` で 1 番目から 8 番目のタブを、`Ctrl+9` で最後のタブを表示します。`Ctrl` の代わりに `Alt` も使えます。これらのキーと全画面表示のキーは変更できません。
- 移動: {{label:Settings.Keybinds.Actions.NEXT_MOVE}}（`Right`）、{{label:Settings.Keybinds.Actions.PREVIOUS_MOVE}}（`Left`）、{{label:Settings.Keybinds.Actions.GO_TO_BRANCH_START}}（`Up`）、{{label:Settings.Keybinds.Actions.GO_TO_BRANCH_END}}（`Down`）、{{label:Settings.Keybinds.Actions.GO_TO_START}}（`Shift+Up`）、{{label:Settings.Keybinds.Actions.GO_TO_END}}（`Shift+Down`）、{{label:Settings.Keybinds.Actions.NEXT_BRANCH}}（`C`）、{{label:Settings.Keybinds.Actions.PREVIOUS_BRANCH}}（`Shift+C`）、{{label:Settings.Keybinds.Actions.NEXT_BRANCHING}}（`Shift+Right`）、{{label:Settings.Keybinds.Actions.PREVIOUS_BRANCHING}}（`Shift+Left`）、{{label:Settings.Keybinds.Actions.NEXT_OPEN_VARIATION}}（`U`）、{{label:Settings.Keybinds.Actions.PREVIOUS_GAME}}（`PageUp`）、{{label:Settings.Keybinds.Actions.NEXT_GAME}}（`PageDown`）。
- 盤と編集: {{label:Settings.Keybinds.Actions.SWAP_ORIENTATION}}（`F`）、{{label:Settings.Keybinds.Actions.EDIT_POSITION}}（`E`）、{{label:Settings.Keybinds.Actions.TAKE_SNAPSHOT}}（`Ctrl/Cmd+Shift+S`）、{{label:Settings.Keybinds.Actions.UNDO}}（`Ctrl/Cmd+Z`）、{{label:Settings.Keybinds.Actions.REDO}}（`Ctrl/Cmd+Shift+Z`）、{{label:Settings.Keybinds.Actions.DELETE_MOVE}}（`Delete`）、{{label:Settings.Keybinds.Actions.DELETE_VARIATION}}（`Ctrl/Cmd+Delete`）、{{label:Settings.Keybinds.Actions.DELETE_MOVES_AFTER}}（`Shift+Delete`）、{{label:Settings.Keybinds.Actions.PROMOTE_VARIATION}}（`Ctrl/Cmd+Up`）、{{label:Settings.Keybinds.Actions.CLEAR_SHAPES}}（`Ctrl+L`）、{{label:Settings.Keybinds.Actions.TOGGLE_BLUR}}（`Ctrl+B`）。
- 分析とパネル: {{label:Settings.Keybinds.Actions.TOGGLE_EVAL_BAR}}（`Z`）、{{label:Settings.Keybinds.Actions.TOGGLE_ALL_ENGINES}}（`Ctrl+A`）、{{label:Settings.Keybinds.Actions.PLAY_BEST_ENGINE_MOVE}}（`Space`）、{{label:Settings.Keybinds.Actions.TOGGLE_THREAT_MODE}}（`X`）、{{label:Settings.Keybinds.Actions.GENERATE_REPORT}}（`F12`）。パネルのキーは `P`（{{label:Board.Tabs.Practice}}）、`A`（{{label:Board.Tabs.Analysis}}）、`B`（{{label:Board.Tabs.Database}}）、`D`（{{label:Board.Tabs.Annotate}}）、`O`（{{label:Board.Tabs.Coach}}）、`I`（{{label:Board.Tabs.Info}}）です。レイアウトのショートカットは {{label:Settings.Keybinds.Actions.APPLY_LAYOUT_1}}（`Ctrl/Cmd+Alt+1`）、{{label:Settings.Keybinds.Actions.APPLY_LAYOUT_2}}（`Ctrl/Cmd+Alt+2`）、{{label:Settings.Keybinds.Actions.APPLY_LAYOUT_3}}（`Ctrl/Cmd+Alt+3`）です。
- 注釈: `1` から `6` で `!!`、`!`、`!?`、`?!`、`?`、`??` を付け外しします。コメントの編集中は、`Tab` と `Shift+Tab` で次の手または前の手に移動します。
- 全画面表示: Windows/Linux では `F11`、macOS では `Ctrl+Cmd+F`。
- 集中モード: {{label:Settings.Keybinds.Actions.TOGGLE_FOCUS_MODE}}（`Ctrl/Cmd+Shift+F`）で、タブとウィンドウのボタンがある上部を隠します。ポインターをウィンドウの上端に動かすと、一時的に表示されます。

[[settings-category:keybinds]] の一番下には、盤に色付きの矢印やマスの印を描くときの「{{label:Settings.Drawing}}」の修飾キーも載っています。
