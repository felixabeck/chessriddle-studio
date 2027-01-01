---
id: engines
title: 国际象棋引擎与分析面板
summary: 安装或添加本地与云端引擎、配置 UCI 选项，并在棋盘上使用实时分析。
source: 7edcdf42ce9e6e78
---

在 [[page:engines]] ({{label:SideBar.Engines}}) 页面管理您的国际象棋引擎。

要添加引擎，请在 [[page:engines]] 上点击 {{label:Common.AddNew}} 打开 {{label:Engines.Add.Title}}：
- {{label:Common.Download}}：使用 {{label:Common.Install}} 从目录安装预配置的引擎（例如 Stockfish）。Maia 会像你所选等级分的真人一样下棋。Leela Chess Zero 仅提供 Windows 版，需要 NVIDIA 显卡。
- {{label:Engines.Add.Cloud}}：使用 {{label:Common.Add}} 添加在线分析引擎（ChessDB 或 Lichess Cloud）。
- {{label:Engines.Add.FromFile}}：注册电脑上已有的 UCI 引擎可执行文件。

在 [[page:engines]] 中选择任意引擎进行配置。对于本地引擎，您可以编辑基本信息、设置默认 UCI 选项（如 Threads、Hash 和 MultiPV）、附加资源文件（如 Syzygy 残局库），点击 {{label:Engines.Settings.Reset}} 恢复默认值、{{label:Common.Duplicate}} 复制配置或 {{label:Common.Remove}} 移除引擎。对于云端引擎，您可以编辑名称和 {{label:Engines.Settings.NumOfLines}}。对于每个引擎，您都可以在{{label:Settings.Drawing.Color}}中选择其卡片和棋盘箭头的颜色，并点击其图像来更换图像。

要使用引擎的更新版本，或引擎的程序文件被移动或替换时，请点击 {{label:Engines.Upgrade.Title}}：从目录中选择一个版本，或点击 {{label:Engines.Program.ChooseFile}}。引擎会保留新程序支持的所有设置，以及颜色和图像。

在分析棋盘上，打开 {{label:Board.Tabs.Analysis}} 标签页：
- 点击 {{label:Board.Analysis.SelectEngines}} 选择要加载到面板中的已安装引擎，或点击 {{label:Board.Analysis.ManageEngines}} 跳转到 [[page:engines]]。
- 点击引擎卡片上的 {{label:Board.Analysis.EnableEngine}} 或 {{label:Board.Analysis.DisableEngine}} 开始或暂停分析，或使用底部的 {{label:Board.Analysis.EnableAllEngines}}。
- 首次打开棋盘时，它会按照 [[setting:engine-start]] 自动启动引擎：默认是你上次手动启动的引擎。
- 点击 {{label:Board.Analysis.CheckThreat}}（或按 {{label:Settings.Keybinds.Actions.TOGGLE_THREAT_MODE}} 快捷键）分析对手的威胁。
- 使用卡片上的变例数选择器挑选 1 到 5 条变例，或点击 {{label:Board.Analysis.EngineSettings}} 调整当前标签页的搜索限制与 UCI 选项等设置。
- 拖动引擎卡片的六点手柄（{{label:Board.Analysis.ReorderEngine}}）可调整顺序或将其拖出到棋盘上作为独立窗口，点击手柄则可用键盘移动。点击 {{label:Board.Area.ReturnToEngines}} 或将窗口拖回标签栏（或 {{label:Board.Tabs.Analysis}} 标题栏）即可放回。点击窗口中的引擎名称，即可在同一位置换上您的另一个引擎。 要在另一块屏幕上显示引擎，请在其拖动手柄菜单或窗口标题栏中选择 {{label:Board.SecondWindow.Move}}（较窄的窗口需要拉宽才能看到该按钮）；主题“分析棋盘、变例、评注与箭头”对第二个窗口作了说明。
- 引擎出错时，点击 {{label:Board.Analysis.RetryEngine}} 旁边的 {{label:Board.Analysis.Logs}} 查看其 UCI 通信日志。对于正在运行的引擎，同一按钮位于其卡片的 {{label:Board.Analysis.EngineSettings}} 中。

通过 [[setting:arrows]] ({{label:Settings.Arrows}}) 控制棋盘上的引擎箭头。本地引擎存储在 [[setting:engines-directory]] 所设定的文件夹中。
