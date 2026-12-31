---
id: feedback
title: 反馈、日志、清除已保存的数据与更新
summary: 发送反馈、打开应用日志、重新加载或清除已保存的数据、查看应用版本信息以及安装更新。
source: 18ee9cd7ae1c0b50
---

使用 [[feedback]] ({{label:Menu.Help.SendFeedback}}) 向开发者直接报告缺陷、提出功能建议、发送表扬或分享其他反馈。

您可以随时通过顶部导航栏中的 {{label:Navigation.Feedback}} 按钮或 {{label:Menu.Help}} -> {{label:Menu.Help.SendFeedback}} 打开反馈表单。

在反馈表单中，您可以选择类型（{{label:Feedback.Type.Bug}}、{{label:Feedback.Type.Suggestion}}、{{label:Feedback.Type.Praise}} 或 {{label:Feedback.Type.Other}}）、编写消息（10 到 5,000 个字符）、可选填用于回复的电子邮箱，并可选附带截屏 ({{label:Feedback.TakeScreenshot}}) 或图片 ({{label:Feedback.ChooseImage}})。您的应用版本和操作系统信息会随消息一并发送。

当 Studio 出现问题或缺少功能时，Coach 可以为你准备一条给 Studio 开发者 Felix 的消息。它显示在回答下方的卡片上：用 {{label:PersonalCoach.Feedback.Send}} 发送，用 {{label:PersonalCoach.Feedback.Edit}} 在反馈表单中修改，或用 {{label:PersonalCoach.Feedback.Decline}} 拒绝。你可以在卡片上阅读完整消息，未经你点击不会发送任何内容。

故障排除工具位于 [[settings-category:advanced]] ({{label:Settings.Advanced}}) 中：
- **日志**：打开 [[setting:open-logs]] ({{label:Menu.Help.OpenLogs}}) 以打开存放应用日志文件的文件夹。
- **重新加载**：打开 [[setting:reload]] ({{label:Menu.View.Reload}}) 以重新加载应用窗口。
- **清除已保存的数据**：打开 [[setting:clear-saved-data]] ({{label:Menu.Help.ClearSavedData}})，确认后即可删除设置、账户和引擎列表、棋盘布局、对手备战以及打开的标签页。包含未保存更改的对局将会丢失，确认提示会显示其数量。PGN 文件、数据库和练习进度会保留。

**应用版本与更新**：
- 通过 {{label:Menu.Help}} -> {{label:Menu.Help.About}}（在 macOS 上位于应用程序菜单下）或在 [[page:settings]] 最底部查看已安装版本、Tauri 版本和操作系统。
- Studio 会在启动后自动检查更新。有可用更新时，确认对话框会询问是否下载。随后会有通知显示进度，更新准备就绪后显示 {{label:Updater.RestartNow}} 按钮。Studio 绝不会自行重启。如果某个标签页可能有未保存的更改，该按钮不会重启 Studio：请先保存更改，然后再次点击。如果不使用该按钮，在 Linux 和 macOS 上，下次打开 Studio 时会启动新版本。在 Windows 上，新版本此时尚未安装，Studio 会再次提示。
