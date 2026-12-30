---
id: coach-notebook
title: 코치: 내 노트북
summary: 일일 백업과 Markdown 내보내기를 지원하며 나만의 체스 원칙, 포지션 레슨, 학습 메모, 실수 집계가 포함된 대국 노트를 Studio에 정리합니다.
source: f44b097d5d4167ff
---

[[page:coach]] ({{label:SideBar.Coach}})를 열고 [[page:coach-notebook]] ({{label:Coach.Section.Notebook}})으로 전환하면 나만의 체스 원칙, 포지션 레슨, 학습 메모, 대국 노트를 한곳에 보관할 수 있습니다. 노트북은 빈 상태로 시작하며 이 컴퓨터에만 저장되고 AI 연결 없이도 동작합니다. AI 연결을 사용하면 개인 Coach에게 하는 질문 등과 함께 노트북의 일부가 AI 제공업체로 전송됩니다. 전송되는 내용은 “Coach 및 AI 연결” 주제에 정리되어 있습니다.

노트북에는 개수가 표시되는 네 개의 탭이 있습니다:
- {{label:Coach.Notebook.Tab.Principles}}: 대국에서 지키고 싶은 규칙과 습관입니다. 과녁 버튼으로 최대 다섯 개의 원칙을 집중 항목으로 지정하세요. 집중 원칙의 카드에는 채워진 과녁과 {{label:Coach.Notebook.Badge.InFocus}}가 표시되고, 카드는 제자리에 그대로 있습니다. 목록을 불러올 때는 집중 원칙이 먼저 표시됩니다. Studio는 세 개 안팎을 권장하며, 원칙을 보관하면 집중에서 해제됩니다. 원칙에는 이를 평가한 최근 대국 노트 최대 10건을 기준으로 «M판 중 N판 지킴»이 표시됩니다.
- {{label:Coach.Notebook.Tab.Lessons}}: 선택적인 수순과 메모가 담긴 핵심 포지션입니다. 레슨 카드에서 {{label:Coach.Notebook.Action.OpenInAnalysis}}을 클릭하면 해당 포지션과 수순을 새 분석 탭에서 엽니다. {{label:LessonTraining.TrainLessons}}을 클릭하면 포지션이 있는 레슨을 제목을 숨긴 채 {{label:Puzzle.Source.Lessons}}에서 훈련합니다.
- {{label:Coach.Notebook.Tab.Notes}}: 자유 형식의 학습 메모, 복기 소감, 알림 내용입니다.
- {{label:Coach.Notebook.Tab.GameNotes}}: 대국 결론, 수별 교훈, 원칙 평가, 대국 실수 집계표입니다.

새 원칙, 레슨, 메모를 만들려면 {{label:Coach.Notebook.Action.New}}를, 카드를 수정하려면 카드의 {{label:Coach.Notebook.Action.Edit}}를 클릭하세요:
- 선택 사항으로 그룹 이름을 지정하면 그룹 제목 아래에 카드가 정리되며, 그룹이 없는 항목이 먼저 표시됩니다. 기존 그룹 이름은 추천 목록으로 나타납니다.
- 레슨에서는 포지션 옆 보드에서 {{label:Coach.Notebook.Dialog.LineLabel}}의 수를 두거나 입력란에 입력하세요. {{label:Coach.Notebook.Dialog.TakeBack}}는 마지막 수를 되돌립니다.
- 메모는 가벼운 서식이 포함된 일반 텍스트로 작성합니다: 문단, `-` 및 `1.` 목록, `**굵게**`, `*기울임꼴*`, 역따옴표로 감싼 인라인 코드.
- 검색 상자로 제목, 메모, 그룹, 출처를 필터링하세요.
- 더 이상 활성화할 필요가 없는 항목은 {{label:Coach.Notebook.Action.Archive}}로 숨기고, 다시 보려면 {{label:Coach.Notebook.ShowArchived}}를 켠 뒤 {{label:Coach.Notebook.Action.Restore}}로 되돌립니다. {{label:Coach.Notebook.Action.Delete}}는 한 번 확인한 뒤 영구 삭제합니다.

분석 보드에서 바로 포지션을 저장하려면 상단 바에서 {{label:Board.Action.More}}를 열고 {{label:Board.Action.SavePositionToNotebook}}를 선택하세요. Studio가 대국을 변경하지 않고 선택한 포지션, 보드 방향, 이어지는 최대 열 수, 대국 헤더의 출처를 미리 채워 줍니다.

레슨은 책이나 온라인 강의의 스크린샷처럼 포지션의 그림을 보관할 수 있습니다:
- 레슨 대화 상자에서 {{label:Coach.Notebook.Picture.Paste}}를 클릭하거나(텍스트 필드 밖에서 Ctrl/Cmd+V) {{label:Coach.Notebook.Picture.Choose}}를 클릭해 JPEG, PNG 또는 WebP 파일을 고르세요. Studio는 AI 연결이 없어도 그림을 레슨과 함께 이 컴퓨터에 저장하고, 레슨에 포지션이 생길 때까지 레슨 카드에 그림을 보여 줍니다. {{label:Coach.Notebook.Picture.Remove}}는 레슨에서 그림을 뺍니다.
- 포지션을 직접 보드에 놓으려면 {{label:Coach.Notebook.Dialog.SetUpPosition}}를 클릭하세요. 옆에서 기물을 보드로 끌어오고, 기물을 보드 밖으로 끌어 지우고, {{label:Coach.Notebook.Dialog.SideToMove}}를 고른 뒤 {{label:Coach.Notebook.SetUp.Apply}}를 클릭합니다. 옮겨 놓는 동안 그림이 보드 옆에 있습니다.
- AI 연결이 있으면 연결 이름이 적힌 버튼을 클릭해 포지션을 읽으세요. 그림에 누구 차례인지 나와 있지 않으면 먼저 {{label:Coach.Notebook.Dialog.SideToMove}}를 정하세요. 읽기는 이 선택을 따릅니다. 첫 그림을 연결로 보내기 전에 Studio가 한 번 묻습니다({{label:Coach.Notebook.Picture.Notice.Title}}).
- 포지션은 {{label:Coach.Notebook.Dialog.PositionLabel}}에 나타나고, {{label:Common.Undo}}는 그 필드에 있던 내용을 되돌립니다. 잘못 읽힌 기물은 그 필드나 {{label:Coach.Notebook.Dialog.SetUpPosition}}로 고치세요.

AI 연결이 있으면 훈련 문서처럼 다른 곳에 적어 둔 메모를 노트북으로 가져올 수 있습니다.
- {{label:Coach.Notebook.Menu.Label}} 메뉴를 열고 {{label:Coach.Notebook.Menu.Import}}을(를) 선택합니다. Word 문서(.docx), 텍스트 파일(.txt), Markdown 파일(.md)을 고르거나 텍스트를 붙여 넣습니다. PDF 파일은 가져올 수 없습니다. Word 문서 속 그림은 본문에서 `[picture 1]`, `[picture 2]`처럼 바뀌며 본문과 함께 전송되지 않습니다. 가져오는 동안 Studio는 문서의 그림을 최대 200개까지 작은 사본으로 보관합니다.
- 대화 상자에 텍스트 크기와 몇 부분으로 나누어 읽는지가 표시됩니다. 연결 이름이 적힌 버튼을 누르기 전에는 아무것도 보내지 않으며, 누르면 텍스트가 부분별로 해당 제공자에게 전송됩니다. 그 연결이 아직 코치 안내에 동의하지 않았으면 대화 상자에서 먼저 {{label:PersonalCoach.ShowNotice}}를 제공합니다.
- 모델은 메모를 내 말 그대로 원칙, 레슨, 노트로 나누고, 메모에 훈련 방식이 적혀 있으면 훈련 계획을 제안합니다. 모델이 자기 조언을 덧붙이지는 않습니다. 그림 속 보드를 다루는 제안에는 그 그림이 함께 보이며, 누르면 크게 볼 수 있습니다.
- 그다음 Studio는 노트북에 이미 있는 제안과, 텍스트에 두 번 나오는 제안의 뒤쪽 사본을 표시합니다. 이 제안들은 꺼진 상태로 시작하고, 첫 번째 사본은 노트북에 이미 있지 않으면 켜진 상태로 남습니다. 모델은 같은 내용이거나 서로 모순되는 제안도 이유와 함께 표시합니다. 모델의 표시 없이 검토를 열려면 {{label:Coach.Import.SkipCompare}}을(를) 누르세요.
- 검토 화면에서 제안마다 켜거나 끄고, {{label:Coach.Import.Review.Edit}}을(를) 눌러 제목, 노트, 그룹, 종류를 바꿉니다. 제안된 계획은 {{label:PersonalCoach.Proposal.Review}}(으)로 검토하고, {{label:Coach.Import.Review.NotImported}}에서 빠진 내용을 확인합니다.
- 이런 제안에 포지션을 넣으려면 제안에서 내 연결 이름이 적힌 버튼을 누르거나, 제안 위의 버튼으로 모든 그림의 포지션을 한꺼번에 읽습니다. 그때에만 그림이 한 번에 하나씩 해당 제공자에게 전송되며, {{label:Common.Stop}}로 읽기를 멈출 수 있습니다. 읽은 포지션은 그림 옆의 작은 보드에 나타납니다. {{label:Coach.Notebook.Dialog.PositionLabel}}에서 고치거나 {{label:Coach.Notebook.Dialog.SideToMove}} 또는 {{label:Coach.Notebook.Dialog.FlipBoard}}를 사용한 뒤 {{label:Coach.Import.Picture.Use}}를 누르면 제안이 그 포지션으로 열리는 레슨이 됩니다. {{label:Coach.Import.Picture.NoPosition}}는 제안을 그대로 두고, {{label:Coach.Import.Picture.UseAll}}는 읽은 포지션을 모두 있는 그대로 사용합니다. Studio는 그림을 저장하지 않으며, 레슨에는 포지션만 남습니다.
- {{label:Coach.Import.Save.Button}}은(는) 켜진 제안을 한 번에 내 항목으로 저장하며, 출처에는 가져오기, 파일(또는 붙여 넣은 텍스트), 날짜가 적힙니다. 그 전에는 아무것도 저장되지 않으며, 검토를 닫을 때 한 번 묻습니다.

대국을 변경하지 않고 분석 보드에서 대국 노트를 작성하세요:
- {{label:Board.Action.More}}를 열고 {{label:Board.Action.GameNote}}를 선택해 열려 있는 대국의 노트를 작성하거나 수정합니다.
- {{label:Board.Analysis.Report}} 패널의 주요 장면에서 {{label:Board.Analysis.Report.Note}}를 클릭해 해당 수에 대한 미리 채워진 교훈을 추가합니다.
- 본선 수에서 마우스 오른쪽 버튼을 클릭하고 {{label:Coach.Notebook.GameNote.AddTakeaway}}를 선택해 그 수에 대한 교훈을 추가합니다. 곁가지 수에는 이 항목이 없습니다.
- {{label:Coach.Notebook.GameNote.ConclusionLabel}}을 작성하고, 본선 수나 대국 전체에 대한 {{label:Coach.Notebook.GameNote.TakeawaysLabel}}을 실수 유형과 함께 추가한 뒤, 집중 원칙을 {{label:Coach.Notebook.GameNote.Kept}}, {{label:Coach.Notebook.GameNote.Broken}}, {{label:Coach.Notebook.GameNote.NotRated}} 중 하나로 직접 표시하세요.
- Studio는 인터페이스 언어로 네 가지 기본 실수 유형({{label:Coach.Notebook.GameNote.DefaultCategory.OwnCandidateMissed}}, {{label:Coach.Notebook.GameNote.DefaultCategory.OpponentCandidateMissed}}, {{label:Coach.Notebook.GameNote.DefaultCategory.CalculationError}}, {{label:Coach.Notebook.GameNote.DefaultCategory.EvaluationError}})을 제공합니다. 노트 대화상자나 집계표 옆의 {{label:Coach.Notebook.GameNote.ManageCategories}}에서 범주를 추가, 이름 변경, 순서 변경, 삭제할 수 있습니다. 이름을 바꾸면 모든 집계가 유지되며, 삭제하면 교훈 텍스트는 남고 범주만 비워집니다.
- 대국 노트는 파일이나 데이터베이스 위치가 아니라 대국의 수순에 연결됩니다. 수순이 완전히 같은 두 대국은 하나의 노트를 공유합니다. 나중에 대국의 수순을 바꾸면 바뀐 대국은 노트 없이 시작하고 기존 노트는 {{label:Coach.Notebook.Tab.GameNotes}}에 그대로 남습니다.

AI 연결이 있으면 직접 주석을 단 게임을 다시 쓰지 않고 게임 노트로 만들 수 있습니다.
- {{label:Coach.Notebook.Tab.GameNotes}} 탭에서 {{label:Coach.GameImport.Entry}}을(를) 클릭하고 {{label:Coach.Section.MyGames}}에서 게임 소스를 선택하세요. 해당 연결이 아직 코치 안내에 동의하지 않았으면 대화 상자에서 먼저 {{label:PersonalCoach.ShowNotice}}를 제공합니다.
- Studio는 이 컴퓨터에 있는 해당 소스의 최신 게임 2,000개를 살펴봅니다. 내 게임이고 내가 쓴 코멘트가 40자 이상인 게임만 읽습니다. 이미 게임 노트가 있는 게임은 제외되며, 수순이 같은 두 게임 중에서는 더 최근 게임만 읽습니다. 게임 전체가 보내기에 너무 길면 메인 라인을 그 안의 모든 코멘트와 함께 보내되 변화는 빼고 보냅니다. 메인 라인이 코멘트와 함께 너무 긴 게임은 코멘트 없이 보내지 않고 제외됩니다. 대화 상자에 살펴본 게임 수와 제외된 이유가 표시됩니다.
- 연결 이름이 적힌 버튼을 클릭하기 전에는 아무것도 전송되지 않습니다. 그 후 각 게임이 수순, 헤더, 내 코멘트와 함께 한 번에 한 게임씩, 한 번 실행에 최대 200게임까지 해당 제공자에게 전송됩니다. 멈추려면 {{label:Coach.GameImport.Stop}}을(를) 클릭하세요. 그때까지 읽은 게임은 검토에 남습니다.
- 모델은 내가 코멘트에 쓴 내용만 사용합니다. 내 말로 결론과 교훈을 쓰고, 자체 평가나 조언을 덧붙이지 않습니다. 교훈은 내 코멘트가 분명히 밝힐 때에만 내 실수 유형 중 하나를 받습니다. 오래된 게임에는 원칙 평가가 붙지 않습니다.
- {{label:Coach.GameImport.Review.Title}}에서 제안된 각 노트를 켜거나 끄고 결론과 교훈을 편집하세요. 아래 목록에는 기록할 내용이 없던 게임과 읽지 못한 게임이 표시됩니다.
- 저장 버튼은 켜진 노트를 모두 한 번에 저장합니다. 그 전에는 아무것도 저장되지 않으며, 기존 게임 노트는 절대 덮어쓰지 않고, 켜져 있거나 편집 중인 노트가 있으면 검토를 닫을 때 한 번 확인합니다. 다음 실행은 아직 읽지 않은 게임부터 이어집니다. 기록할 내용이 없었거나 노트를 꺼서 게임 노트가 없는, 이전에 읽은 게임은 제외되고 개수가 표시됩니다. 다시 읽으려면 {{label:Coach.GameImport.IncludeRead}}을(를) 선택하세요.

AI 연결이 있으면 대국마다 한 줄씩 적은 기록표처럼 따로 관리하는 대국 기록도 대국 메모가 될 수 있습니다:
- {{label:Coach.Notebook.Tab.GameNotes}} 탭에서 {{label:Coach.SheetImport.Entry}}를 누르고 내 대국의 출처를 고른 다음 Word, 텍스트 또는 Markdown 파일을 고르거나 텍스트를 붙여 넣습니다.
- 연결 이름이 적힌 버튼을 누르기 전에는 아무것도 전송되지 않습니다. 그 후 기록표가 부분별로 해당 제공자에게 전송됩니다. 모델은 각 대국에 대해 직접 쓴 내용만 옮깁니다: 적힌 날짜, 상대, 색, 결과, 대국에 대한 모든 글을 결론으로, 그리고 글에 나오는 수마다 교훈 하나.
- Studio는 이 컴퓨터에서 날짜, 상대, 색, 결과로 내 대국 가운데 각 대국을 찾습니다. 내 대국은 전송되지 않습니다. 여러 대국이 해당되면 하나를 고르고, 저장할 때까지 선택을 바꿀 수 있습니다. 날짜가 없는 항목은 최신 대국 가운데 정확히 하나만 해당되어야 합니다. 내 대국이 없는 항목은 저장되지 않습니다.
- {{label:Coach.SheetImport.Review.Title}}에서 메모마다 켜거나 끄고 편집합니다. 대국에 이미 메모가 있으면 글이 그 아래에 덧붙여지고 검토 화면에 결과가 표시됩니다. 메모에 이미 있는 글은 다시 추가되지 않으며 메모의 나머지 내용은 그대로 남습니다.

{{label:Coach.Notebook.Tab.GameNotes}} 탭에서 노트를 복기하고 패턴을 확인하세요:
- 대국자 이름, 결론, 교훈 내용으로 검색하고 노트를 수정·삭제하거나 작은 보드에서 교훈의 포지션을 펼쳐 볼 수 있습니다.
- {{label:Common.OpenGame}}을 클릭하면 저장된 내 대국이 내 코멘트와 함께 열립니다. Studio는 그 대국을 확실히 찾을 수 없을 때만 저장된 수순의 사본을 엽니다. 교훈에서 {{label:Coach.Notebook.Action.OpenInAnalysis}}을 클릭하면 대국이 해당 수 위치에서 열립니다.
- {{label:Coach.Notebook.Tally.Title}}는 {{label:Coach.Notebook.Tally.WindowLast10}}, {{label:Coach.Notebook.Tally.WindowLast30}}, {{label:Coach.Notebook.Tally.WindowAll}} 대국 노트를 기준으로 범주별 교훈 수를 집계하고 숫자 옆에 막대를 그립니다. 노트에 시간 제한이 서로 다른 대국이 있으면 옆의 버튼으로 선택한 시간 제한만 집계합니다. 이 선택은 원칙 평가와 훈련 리뷰에도 적용됩니다.

내보내기나 백업 확인은 {{label:Coach.Notebook.Menu.Label}} 메뉴를 여세요:
- {{label:Coach.Notebook.Menu.Export}}를 선택하면 모든 활성 항목, 보관된 항목 부록, 대국 노트가 담긴 하나의 Markdown 문서로 저장됩니다. 체스 이력이 담긴 프로필, 훈련 계획과 훈련 기록, 퍼즐 메모도 함께 담깁니다.
- Studio는 매일 첫 변경 전에 자동으로 일일 백업을 저장하고 최신 일곱 개를 유지합니다. 노트북 형식을 업그레이드하기 전에는 백업 폴더에 별도 백업도 저장합니다. 메뉴에 최신 백업 날짜가 표시됩니다.
- 노트북 파일이 손상된 경우 Studio는 파일을 건드리지 않고, 가장 최근의 정상 백업을 복원하거나 {{label:Coach.Notebook.Recovery.StartEmpty}}를 선택하는 두 가지 복구 작업을 제공합니다. 두 작업 모두 손상된 파일을 별도 사본으로 보존합니다.
