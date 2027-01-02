---
id: library-and-files
title: 파일 및 라이브러리
summary: 작업 폴더 설정, PGN 파일 생성 및 정리, 대국 열기와 저장, 휴지통 관리, 이전 버전 복원.
source: 3228cfddf1d734f0
---

[[page:library]] ({{label:SideBar.Library}})에는 작업 공간의 PGN 파일(대국, 레퍼토리, 토너먼트, 퍼즐 및 기타 파일)과 기보 데이터베이스가 함께 모여 있습니다.

파일을 만들기 전에 먼저 작업 폴더를 선택하세요. 아직 폴더가 설정되지 않았다면 [[page:library]]에서 {{label:Files.ChooseFolder}}을(를) 클릭하거나 [[settings-category:directories]] 아래의 [[setting:files-directory]] ({{label:Settings.Directories.Files}})에서 지정하세요.

[[page:library]]에서 할 수 있는 작업:
- {{label:Files.CreateFile}}을(를) 클릭해 새 PGN 파일을 만들거나 {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InFiles}}을(를) 클릭해 하위 폴더로 파일을 정리합니다. 폴더 이름은 {{label:Library.Folders.Rename}}(해당 행의 연필)로 바꿉니다. 안에 있는 파일의 훈련 진행 상황은 그대로 유지됩니다. {{label:Library.Folders.OnlineGames}}은(는) 이름이 바뀌지 않으며 항상 마지막에 표시됩니다.
- {{label:Common.Search}} 입력란과 {{label:Files.FileType}} 드롭다운을 사용해 파일 유형이나 {{label:Library.GamesDatabase}}별로 필터링합니다.
- 파일을 선택하면 포함된 대국을 미리 보거나(미리보기는 눈 버튼으로 수를 숨길 수 있습니다, [[setting:hide-preview-moves]]), 분석 보드에서 열거나, {{label:Board.Action.More}} (⋯) -> {{label:Files.Rename}}, {{label:Files.Move}}, {{label:Common.Delete}} 작업을 실행할 수 있습니다.
- 파일 미리보기의 {{label:Board.Action.More}} (⋯) -> {{label:Databases.Settings.ExportPGN}}은(는) 파일과 똑같은 사본(예: 모든 변화가 포함된 레퍼토리)을 원하는 위치에 저장합니다.
- Linux와 macOS에서는 계정에서 다운로드한 게임과 검색 색인이 있는 다른 PGN 파일의 경우, {{label:Collections.SearchGames}}을(를) 클릭하면 같은 게임이 필터와 선수 및 오프닝 통계가 있는 데이터베이스 보기로 표시됩니다. 목록에서 이러한 파일을 두 번 클릭해도 같은 보기가 열립니다. 원본은 계속 PGN 파일이며, 그곳에서 변경한 내용은 이 파일에 저장됩니다. 검색 색인이 있는 게임 파일의 목록은 가장 최근 게임부터 시작합니다. 목록 위의 {{label:Files.GameOrder.File}}을(를) 선택하면 파일에 있는 순서대로 게임이 표시됩니다.
- PGN 파일이나 대국 하나를 데이터베이스로 끌어다 놓으면 복사됩니다. 파일 관리자의 PGN 파일을 데이터베이스에 놓으면 가져오고, 그 밖의 곳에 놓으면 보드 탭으로 열립니다.
- {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InDatabases}}로 데이터베이스용 폴더를 만듭니다. 데이터베이스와 폴더를 끌어다 넣거나 {{label:Files.Move}}를 사용하세요. 이 폴더는 데이터베이스 폴더 안의 실제 폴더입니다. 다운로드한 상대의 대국은 {{label:Library.Folders.Opponents}}에 저장됩니다. 내 온라인 대국은 {{label:Library.Folders.OnlineGames}}에 저장됩니다. Windows에서는 데이터베이스 폴더 안에, Linux와 macOS에서는 내 파일 사이에 PGN 파일로 저장됩니다. 대국은 원하는 곳으로 옮길 수 있습니다.

분석 보드에서 파일을 편집할 때:
- 보드 상단 표시줄의 저장 버튼(자동 저장이 꺼져 있거나, 사용할 수 없거나, 실패했을 때 표시), 애플리케이션 메뉴의 {{label:Common.Save}}, 또는 {{label:Settings.Keybinds.Actions.SAVE_FILE}} 단축키로 변경 내용을 저장하세요.
- 열려 있는 파일의 편집 내용을 자동으로 저장하려면 [[setting:auto-save]] ({{label:Settings.AutoSave}})을(를) 켜세요.
- 현재 대국을 다른 라이브러리 파일이나 데이터베이스에 저장하려면 애플리케이션 메뉴의 {{label:Board.Database.Save}}(또는 보드 상단 표시줄의 {{label:Board.Action.More}} -> {{label:Board.Database.Save}})을(를) 사용하세요.

파일을 {{label:Files.Trash}}로 옮겨도 즉시 영구 삭제되지는 않습니다. 알림에서 바로 {{label:Common.Undo}}을(를) 클릭하거나, [[page:library]]의 {{label:Files.Trash}} 섹션으로 스크롤하여 {{label:Files.Restore}}, {{label:Files.DeletePermanently}} 또는 {{label:Files.EmptyTrash}}을(를) 실행할 수 있습니다.

Studio는 PGN 파일의 이전 버전을 보관합니다. 매시간 첫 번째 변경 전에 파일을 변경 전 상태로 저장하며 최신 30개 버전을 유지합니다. [[page:library]]에서 파일을 선택하고 {{label:Board.Action.More}} (⋯) -> {{label:VersionHistory.Open}}을 선택하세요. {{label:VersionHistory.Restore}}는 해당 버전을 되돌리며(레퍼토리의 경우 연습 진행 상황도 함께 복원) 먼저 현재 상태를 저장합니다. {{label:VersionHistory.RestoreAsCopy}}는 연습 진행 상황 없이 별도의 파일을 만듭니다. 독립 데이터베이스(PGN 파일에 연결된 데이터베이스는 해당 PGN 파일에 기록이 남음)의 경우 해당 {{label:VersionHistory.Open}}에서 {{label:VersionHistory.DatabaseSwitch}}를 켜면 Studio가 최신 5개 버전을 유지합니다. 파일이 영구 삭제되면 그 버전들은 [[setting:version-history]]에 나타나며, 삭제된 레퍼토리를 복원할 때 연습 진행 상황이 아직 남아 있으면 함께 복원됩니다.

ChessRiddle 계정이 연결되어 있으면 [[page:library]]에서 {{label:Library.Sync.Action}}을(를) 클릭하여 선택한 PGN 파일과 기보 데이터베이스를 ChessRiddle의 비공개 라이브러리에 동기화할 수 있습니다(최대 100개 파일, 파일당 5 MB, 40,000수 및 5,000국). 수정, 이름 변경, 선택 해제, 삭제는 ChessRiddle에 있는 파일에 자동으로 반영되며, 다운로드한 대국 기록은 로컬에만 남습니다. 동기화를 끌 때는 ChessRiddle에 동기화된 파일을 유지하거나 제거할 수 있습니다. 다른 컴퓨터에서 파일을 사용하려면 그곳에서 같은 계정으로 로그인하고 동기화를 켜세요. 다른 기기의 파일이 동기화 창에 표시되며, {{label:Library.Sync.Remote.Get}}(으)로 내려받을 수 있습니다. 그 뒤로는 한 기기에서 수정한 내용이 다른 기기에도 반영되고, Studio는 1분마다 ChessRiddle을 확인합니다. 새 이름은 ChessRiddle에 표시되지만 다른 컴퓨터에는 반영되지 않습니다. 한 컴퓨터에서 파일의 선택을 해제하거나 파일을 삭제하거나 ChessRiddle에서 제거하면, 다른 컴퓨터는 자기 파일을 그대로 두고 "{{label:Library.Sync.File.RemovedElsewhere}}"(으)로 표시합니다. 거기서 {{label:Library.Sync.File.UploadAgain}}을(를) 선택하면 파일이 ChessRiddle로 돌아가고, {{label:Files.MoveToTrash}}을(를) 선택하면 PGN 파일이 그 컴퓨터에서도 제거됩니다. 한 파일이 두 기기에서 변경되었거나 기기와 ChessRiddle에 이름은 같지만 내용이 다른 파일이 있으면 Studio가 어떤 버전을 남길지 묻습니다: {{label:Library.Sync.Conflict.UseWebsite}}, {{label:Library.Sync.Conflict.KeepMine}}, {{label:Library.Sync.Conflict.KeepBoth}}. 다른 데이터베이스 폴더를 선택했는데 동기화된 데이터베이스가 그 안에 없으면 데이터베이스 동기화가 일시 중지되고, Studio가 ChessRiddle에 있는 사본을 어떻게 할지 묻습니다: {{label:Library.Sync.DatabaseFolder.Keep}}, {{label:Library.Sync.DatabaseFolder.Remove}}. 웹사이트는 계속 읽기 전용입니다.
