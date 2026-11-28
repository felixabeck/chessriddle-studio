---
id: coach-notebook
title: 코치: 내 노트북
summary: 일일 백업과 Markdown 내보내기를 지원하며 나만의 체스 원칙, 포지션 레슨, 학습 메모를 Studio에 정리합니다.
source: 6a6c0ad25072eb30
---

[[page:coach]] ({{label:SideBar.Coach}})를 열고 [[page:coach-notebook]] ({{label:Coach.Section.Notebook}})으로 전환하면 나만의 체스 원칙, 포지션 레슨, 학습 메모를 한곳에 보관할 수 있습니다. 노트북은 빈 상태로 시작하며 이 컴퓨터에만 저장되고 AI 연결 없이도 동작합니다.

노트북에는 개수가 표시되는 세 개의 탭이 있습니다:
- {{label:Coach.Notebook.Tab.Principles}}: 대국에서 지키고 싶은 규칙과 습관입니다. 최대 다섯 개의 원칙을 집중 항목으로 지정하면 {{label:Coach.Notebook.Focus.Heading}} 아래 맨 위에 표시됩니다. Studio는 세 개 안팎을 권장하며, 원칙을 보관하면 집중에서 해제됩니다.
- {{label:Coach.Notebook.Tab.Lessons}}: 선택적인 수순과 메모가 담긴 핵심 포지션입니다. 레슨 카드에서 {{label:Coach.Notebook.Action.OpenInAnalysis}}을 클릭하면 해당 포지션과 수순을 새 분석 탭에서 엽니다.
- {{label:Coach.Notebook.Tab.Notes}}: 자유 형식의 학습 메모, 복기 소감, 알림 내용입니다.

새 항목을 만들려면 {{label:Coach.Notebook.Action.New}}를, 카드를 수정하려면 {{label:Coach.Notebook.Action.Edit}}를 클릭하세요:
- 선택 사항으로 그룹 이름을 지정하면 그룹 제목 아래에 카드가 정리되며, 그룹이 없는 항목이 먼저 표시됩니다. 기존 그룹 이름은 추천 목록으로 나타납니다.
- 메모는 가벼운 서식이 포함된 일반 텍스트로 작성합니다: 문단, `-` 및 `1.` 목록, `**굵게**`, `*기울임꼴*`, 역따옴표로 감싼 인라인 코드.
- 검색 상자로 제목, 메모, 그룹, 출처를 필터링하세요.
- 더 이상 활성화할 필요가 없는 항목은 {{label:Coach.Notebook.Action.Archive}}로 숨기고, 다시 보려면 {{label:Coach.Notebook.ShowArchived}}를 켠 뒤 {{label:Coach.Notebook.Action.Restore}}로 되돌립니다. {{label:Coach.Notebook.Action.Delete}}는 한 번 확인한 뒤 영구 삭제합니다.

분석 보드에서 바로 포지션을 저장하려면 상단 바에서 {{label:Board.Action.More}}를 열고 {{label:Board.Action.SavePositionToNotebook}}를 선택하세요. Studio가 대국을 변경하지 않고 선택한 포지션, 보드 방향, 이어지는 최대 열 수, 대국 헤더의 출처를 미리 채워 줍니다.

내보내기나 백업 확인은 {{label:Coach.Notebook.Menu.Label}} 메뉴를 여세요:
- {{label:Coach.Notebook.Menu.Export}}를 선택하면 모든 활성 항목과 보관된 항목 부록이 담긴 하나의 Markdown 문서로 저장됩니다.
- Studio는 매일 첫 변경 전에 자동으로 일일 백업을 저장하고 최신 일곱 개를 유지합니다. 메뉴에 최신 백업 날짜가 표시됩니다.
- 노트북 파일이 손상된 경우 Studio는 파일을 건드리지 않고, 가장 최근의 정상 백업을 복원하거나 {{label:Coach.Notebook.Recovery.StartEmpty}}를 선택하는 두 가지 복구 작업을 제공합니다. 두 작업 모두 손상된 파일을 별도 사본으로 보존합니다.
