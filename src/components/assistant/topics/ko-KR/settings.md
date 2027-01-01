---
id: settings
title: 설정 개요
summary: 보드, 분석 및 기보, 레퍼토리 훈련, AI, 일반, 사운드, 단축키, 파일 및 폴더, 고급 설정을 찾고 검색합니다.
source: 302a9abd213fd561
---

애플리케이션 메뉴에서 [[page:settings]] ({{label:SideBar.Settings}})를 엽니다(macOS에서는 Cmd+,). [[page:settings]] 상단의 {{label:Common.Search}} 바로 제목, 설명, 그룹 또는 키워드로 모든 설정을 필터링하고 Escape를 눌러 검색을 지웁니다.

설정은 체스와 앱의 두 사이드바 그룹으로 나뉩니다.

체스:
- [[settings-category:board]] ({{label:Settings.Board}}): 보드 모습과 기물 이동 방식. [[setting:board-image]], [[setting:board-wood-texture]], [[setting:piece-set]], [[setting:piece-size]], [[setting:coordinates]], [[setting:board-border]], [[setting:board-border-color]], [[setting:animation-speed]], [[setting:piece-dest]], [[setting:move-highlight]], [[setting:move-highlight-color]], [[setting:move-highlight-opacity]], [[setting:move-method]], [[setting:text-input]], [[setting:auto-promote]], [[setting:flip-board-after-move]], [[setting:arrows]], [[setting:variation-arrows]], [[setting:snap-arrows]], [[setting:consecutive-arrows]], [[setting:erase-drawables]] 포함.
- [[settings-category:analysis]] ({{label:Settings.Analysis}}): 기보, 탐색, 패널 배치, 자동 저장. [[setting:move-notation]], [[setting:material-display]], [[setting:scroll-moves]], [[setting:choose-variation]], [[setting:preview-board]], [[setting:hide-preview-moves]], [[setting:default-panel-tab]], [[setting:default-repertoire-panel-tab]], [[setting:engine-start]], [[setting:board-layout]], [[setting:auto-save]]. 대국 검토 설정도 여기에 있습니다: [[setting:review-marks]], [[setting:review-lines]], [[setting:background-review-enabled]], [[setting:background-review-include-older]], [[setting:background-review-strength]].
- [[settings-category:repertoire]] ({{label:Settings.Repertoire}}): 레퍼토리 커버리지 기준과 연습 일정. [[setting:repertoire-depth]], [[setting:practice-grading]], [[setting:practice-new-per-session]].
- [[settings-category:coach]] ({{label:Settings.AI}}): Coach의 AI 연결을 관리하고, 응답 모델을 [[setting:coach-model]]에서, Coach의 로컬 엔진을 [[setting:coach-engine]]에서 선택합니다. 음성 설정: [[setting:coach-read-aloud]], [[setting:coach-voice]], [[setting:coach-voice-speed]], [[setting:coach-voice-downloads]].

앱:
- [[settings-category:general]] ({{label:Settings.General}}): 언어, 테마, 글꼴 크기, 입력 설정. [[setting:language]], [[setting:theme]], [[setting:font-size]], {{label:Settings.Appearance.TitleBar}}(Windows 및 Linux용), [[setting:spell-check]].
- [[settings-category:sound]] ({{label:Settings.Sound}}): 수 소리 음량과 사운드 팩. [[setting:volume]], [[setting:sound-collection]].
- [[settings-category:keybinds]] ({{label:Settings.Keybinds}}): 키보드 단축키를 사용자 지정하고 {{label:Common.Reset}}으로 초기화하며 {{label:Settings.Drawing}} 마우스 보조 키를 확인합니다.
- [[settings-category:directories]] ({{label:Settings.Directories}}): 저장 폴더를 [[setting:files-directory]], [[setting:databases-directory]], [[setting:engines-directory]], [[setting:puzzles-directory]]로 구성합니다. [[setting:version-history]]에서는 저장된 버전이 차지하는 공간을 확인하고, 더 이상 존재하지 않는 파일의 버전을 복원하거나 삭제하거나, 모든 버전을 삭제할 수 있습니다.
- [[settings-category:advanced]] ({{label:Settings.Advanced}}): 유지 관리 도구. [[setting:restore-open-tabs]], [[setting:reload]], [[setting:clear-saved-data]], [[setting:open-logs]] 포함.
