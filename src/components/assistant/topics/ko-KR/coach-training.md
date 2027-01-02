---
id: coach-training
title: 코치: 나만의 훈련
summary: Studio 안에서 나만의 훈련 계획, 학습 자료, 분 단위 세션 기록, 주간·월간 회고를 내 규칙대로 관리하세요.
source: 3b334529d3ca2b68
---

[[page:coach]] ({{label:SideBar.Coach}})를 열고 [[page:coach-training]] ({{label:Coach.Section.Training}})으로 전환하면 훈련 계획, 학습 자료, 세션 기록, 회고를 한곳에서 관리할 수 있습니다. 여기의 모든 기능은 AI 연결 없이 작동하며 강제되는 항목이 없습니다. AI 연결을 사용하지 않는 한 훈련 내용은 이 컴퓨터에 남습니다. 사용하면 개인 Coach에게 질문할 때마다 그 일부가 AI 제공업체로 전송됩니다. 전송되는 내용은 “Coach 및 AI 연결” 주제에 정리되어 있습니다.

아직 계획이 없으면 {{label:Coach.Section.Training}}에서 계획을 어떻게 세울지 묻습니다.
- {{label:Coach.Training.Setup.PlanWithCoach}}: AI 연결이 있을 때 표시됩니다. 사이드 패널에서 코치를 열고 훈련 계획을 함께 세워 달라고 요청합니다. 현재 대화에 이미 메시지가 있으면 코치가 먼저 묻습니다: {{label:PersonalCoach.Start.Question.New}}, {{label:PersonalCoach.Start.Question.Continue}} 또는 {{label:PersonalCoach.Start.Question.NotNow}}. 계획을 제안하기 전에 코치는 아직 모르는 경우 일주일에 쓸 수 있는 시간, 이루고 싶은 목표, 대략적인 실력을 묻습니다. “{{label:Coach.WriteAccess.Training}}”의 쓰기 권한이 켜져 있는 동안에는(처음에는 켜져 있습니다) 코치가 계획을 직접 저장하며, 이를 실행 취소할 수 있습니다. 꺼져 있으면 코치는 계획을 제안만 하고, 계획 편집기에서 직접 저장해야 합니다.
- {{label:Coach.Training.Setup.StartFromTemplate}}: 주당 훈련 시간(1~40시간)을 입력하고 {{label:Coach.Training.Setup.UseTemplate}}을 선택합니다. 템플릿은 시간을 네 영역으로 똑같이 나눕니다: 수읽기(얼마나 잘 생각할 수 있나?), 공부(무엇을 알고 이해하나?), 실전(얼마나 잘 적용하나?), 복기(내 대국에서 무엇을 배울 수 있나?). 템플릿은 사용자에 대해 아무것도 모릅니다. 저장하기 전에 무엇이든 바꾸세요. 레이팅이 낮을수록 보통 전술 훈련의 효과가 크고, 레이팅이 오를수록 오프닝 준비가 더 중요해집니다. 계획의 메모가 네 영역을 설명하고, 계획에는 주간 질문 세 개와 월간 질문 세 개가 들어갑니다.
- {{label:Coach.Training.Setup.HavePlan}}: 빈 계획 편집기를 열어 자신만의 구조를 처음부터 입력할 수 있습니다.
- {{label:Coach.Training.Setup.NotNow}}: 지금은 설정을 건너뛰고 선택을 기억합니다. {{label:Coach.Training.Tab.Plan}}의 {{label:Coach.Training.Plan.StartPlan}}으로 언제든 같은 질문으로 돌아갈 수 있습니다.

AI 연결이 없으면 선택지 아래의 한 줄이 {{label:Coach.Training.Setup.OpenAiSettings}}으로 안내하며, 그곳에서 코치를 연결할 수 있습니다.

이 섹션에는 네 가지 보기와 상단의 {{label:Coach.Training.Action.LogSession}} 버튼이 있습니다:
- {{label:Coach.Training.Tab.Calendar}}: 계획과 실제 훈련을 따로 보여 줍니다. 위쪽의 하루에는 계획한 할 일이, 그 아래에는 {{label:Coach.Training.Day.Additional}}, 곧 어떤 할 일에도 속하지 않는 훈련이 나옵니다. 주간 보기에서 회색 기둥은 계획입니다. 그 앞의 막대는 실제로 한 것으로 훈련 영역의 색으로 표시되고, 줄무늬 부분은 추가 훈련입니다. 월간 보기에서는 모든 날에 같은 눈금으로 훈련한 분만큼 칸이 채워지고, 회색 높이는 그날의 계획입니다. 할 일을 직접 체크할 때 시간을 고칠 수 있습니다. 한 주는 계획에 설정된 요일(기본값 월요일)에 시작하며, 그 날짜들 아래에 각 영역의 선택적 주간 목표와 나란히 기록된 분, 영역 없는 분, 합계와 세션 수, 그리고 그 주의 세션 노트가 최신순으로 나옵니다. 레이팅, 승패 결과, 연속 기록은 표시되지 않습니다.
- {{label:Coach.Training.Tab.Plan}}: 목표, 자유 메모(휴식일 같은 나만의 규칙을 적는 곳), 한 주의 시작 요일, 선택적 주간 목표가 있는 훈련 영역, 주간·월간 회고 질문을 보여 줍니다. {{label:Coach.Notebook.Action.Edit}}를 클릭해 무엇이든 바꿀 수 있으며, 영역 이름을 바꾸면 기록된 세션이 유지되고 영역을 제거하면 해당 세션, 할 일, 자료는 영역 없음으로 남습니다.
- {{label:Coach.Training.Tab.Materials}}: 책, 강좌, 퍼즐 모음 등 자료를 선택적 종류, 영역, 위치, 메모와 함께 정리합니다. 웹 주소는 클릭하면 브라우저에서 열리고, 책장 위치 같은 메모는 일반 텍스트로 표시됩니다. 자료에 {{label:Coach.Training.MaterialDialog.SourceLabel}}(예: 강좌 플랫폼)와 {{label:Coach.Training.MaterialDialog.SeriesLabel}}를 지정하면 목록이 한 시리즈의 자료를 한 줄로 접어 줍니다. {{label:Coach.Training.MaterialDialog.StatusLabel}}는 그 자료가 지금 어떤 상태인지 나타냅니다: {{label:Coach.Training.MaterialStatus.Active}}, {{label:Coach.Training.MaterialStatus.Library}}, {{label:Coach.Training.MaterialStatus.Completed}}. 목록 위의 버튼으로 상태별로 볼 수 있습니다. Studio가 상태를 스스로 바꾸는 일은 없습니다. 자료가 많으면 코치에게 정리를 부탁하세요. 코치가 그룹을 제안하고 동의를 받은 뒤 정리하며, 한 번에 모두 되돌릴 수 있습니다.
- {{label:Coach.Training.Tab.Reviews}}: 제안된 회고와 저장된 주간·월간 회고를 최신순으로 보여 줍니다.

할 일을 추가하려면 해당 날짜의 “{{label:Coach.Training.Day.AddPlaceholder}}” 칸에 입력하세요. “{{label:Coach.Training.Day.More}}”에서는 분, 영역, 자료, 활동도 지정할 수 있습니다. 거기서 “{{label:Coach.Training.Task.Repeat}}”을 켜면 정한 마지막 날까지 선택한 요일마다 할 일이 들어갑니다(예: 매주 화요일). “{{label:Coach.Training.Action.AddEvent}}”로 대회, 클럽의 밤 또는 다른 일정을 추가하며, 하루짜리 일정은 “{{label:Coach.Training.Event.RepeatsWeekly}}”로 반복할 수 있습니다. 한 주만 빼려면 그날의 일정을 “{{label:Coach.Notebook.Action.Edit}}”으로 열고 “{{label:Common.Delete}}”를 클릭한 다음 “{{label:Coach.Training.Event.DeleteOnlyThisWeek}}”을 선택하세요.

일정 옆의 “{{label:Coach.Training.Event.AddToGoogle}}”는 일정이 채워진 Google 페이지를 열며, 저장은 그곳에서 합니다. 반복 일정은 빼 둔 주를 포함해 모든 주가 Google로 전달됩니다. “{{label:Coach.Training.Period.Month}}” 보기에서 “{{label:Coach.Training.Month.Export}}”는 할 일을 제외한 일정을 다른 캘린더 앱에서 쓸 파일로 저장합니다. 이후 Studio에서 바꾼 내용은 그 캘린더에 반영되지 않습니다.

“{{label:Coach.Training.AutoLog.Label}}”이 켜져 있으면 Studio가 볼 수 있는 것을 스스로 기록하고 체크합니다. 각 트레이너, 연결된 계정의 래피드와 클래식 대국, 끝난 내 대국을 연구한 시간, 그리고 ChessRiddle 계정이 연결되어 있으면 웹사이트나 앱에서 푼 퍼즐이 여기에 해당합니다. “{{label:Coach.Training.AutoLog.FastGames}}”을 켜면 블리츠와 불릿 대국도 더해집니다. 2분 미만의 훈련은 하루와 활동 단위로 합쳐서 셉니다. 동영상, 책, 클럽 대국은 직접 기록하세요. 기록된 시간(분)이 과제의 시간에 이르면 과제가 체크됩니다. 온라인 대국에는 대신 “{{label:Coach.Training.Task.GamesLabel}}”를 입력할 수 있습니다. 그러면 짧은 대국이라도 그 수를 채우면 체크됩니다.

자료에는 파일을 하나 첨부할 수 있습니다. AI 연결이 있으면 자료를 추가하면서 “{{label:Coach.Training.MaterialDialog.FileChoose}}” 버튼으로 고르거나 나중에 자료의 “{{label:Coach.Training.Materials.File.Attach}}” 버튼으로 고르세요. Word 문서(.docx), 텍스트 또는 Markdown 파일(.txt, .md), PDF 또는 PGN 파일을 선택할 수 있습니다. Studio는 파일을 한 번 읽고 그 텍스트를 부분으로 나누어 이 컴퓨터에 보관합니다. 파일 자체는 원래 위치에 그대로 있으며, Studio는 파일 이름만 보관하고 위치는 보관하지 않습니다. PDF에는 실제 텍스트가 있어야 합니다. 스캔한 페이지와 그림은 읽을 수 없고 다이어그램은 제외됩니다. 파일을 첨부할 때는 아무것도 전송되지 않습니다. 질문에 필요하면 개인 Coach가 파일의 부분을 살펴보고 검색하여 필요한 부분을 읽으며, 그 부분만 파일 이름과 함께 AI 제공업체로 전송됩니다. {{label:Coach.Training.Materials.File.Replace}}은 다른 파일을 대신 읽고, {{label:Coach.Training.Materials.File.Remove}}은 보관된 텍스트를 삭제합니다. 보관된 텍스트는 내보내기와 노트북 백업에 포함되지 않으며, 내보내기에는 파일 이름이 표시됩니다.

Word 문서의 그림은 텍스트와 함께 보관됩니다. 문서의 다이어그램을 레슨으로 만들려면 Coach에게 요청하세요. 예: “미들게임 부분으로 레슨을 만들어 줘”. Coach는 포지션을 읽고 본문의 수와 맞춰 본 뒤, 하나하나 묻지 않고 포지션, 수순, 설명, 원본 그림이 담긴 레슨을 저장합니다. 이미 있는 레슨은 다시 저장하지 않습니다. 분명하게 읽지 못한 그림은 Coach가 알려 줍니다. 그런 레슨에는 그림과 설명만 남고 포지션은 직접 놓으면 됩니다. 긴 문서는 여러 번의 답변이 필요합니다. “계속”이라고 쓰세요. 한 답변이 저장한 것은 모두 실행 취소할 수 있습니다. 질문에 첨부한 그림으로도 똑같이 할 수 있으며, 한 그림에 보드가 여러 개 있어도 됩니다. Studio가 그림을 보관하기 전에 첨부한 문서는 해당 줄에 표시됩니다. {{label:Coach.Training.Materials.File.Replace}}로 다시 첨부하세요.

{{label:Coach.Section.Training}} 어디서나 {{label:Coach.Training.Action.LogSession}}을 클릭하면 Studio 안에서 했든, 책이나 실제 체스판에서 했든 세션을 분 단위로 직접 기록할 수 있습니다. 날짜(기본값 오늘), 분, 선택적 영역, 선택적 미완료 자료, 메모를 입력하고 나중에 수정하거나 삭제하세요.

주간 및 월간 회고는 제안될 뿐 강요되지 않습니다:
- [[page:coach]]를 열면 Studio는 가장 최근에 끝난 주 또는 가장 최근에 끝난 달력 월이 아직 회고되거나 건너뛰어지지 않았고, 계획이 있거나 그 기간에 기록된 세션이 있는지 확인합니다. 항상 직전에 끝난 기간 하나만 제안되며 밀린 목록은 쌓이지 않고 [[page:coach]] 밖에서는 아무것도 표시되지 않습니다.
- 회고를 쓰지 않고 넘기려면 {{label:Coach.Training.Review.Skip}}을 선택하고, 회고를 시작하면 질문 옆에 세 가지 사실 블록이 표시됩니다: {{label:Coach.Training.Review.Facts.Training}}(목표 대비 기록된 분), {{label:Coach.Training.Review.Facts.OwnGames}}(로컬 검토 캐시의 검토된 대국 수와 유형별 실수), {{label:Coach.Training.Review.Facts.GameNotes}}(노트 수, 분류별 배운 점, 지켜지거나 어긴 원칙 수).
- 월간 회고에는 {{label:Coach.Training.Review.RatingsTitle}}도 포함되어 래피드나 오프라인 레이팅 등을 직접 입력할 수 있으며, 이전 월간 회고의 레이블과 최대 6개의 이전 값이 나란히 표시됩니다. 값을 비워 두면 저장 시 해당 줄은 제외됩니다.
- 회고는 저장 당시 표시된 사실을 그대로 보관합니다. 나중에 회고를 수정해도 답변과 레이팅만 바뀌고 저장된 사실은 다시 쓰이지 않으며, {{label:Common.Delete}}는 삭제 전 한 번 확인을 묻습니다.

훈련 기능은 [[page:coach-notebook]] ({{label:Coach.Section.Notebook}})과 같은 로컬 데이터베이스를 사용합니다. 노트북 섹션의 {{label:Coach.Notebook.Menu.Label}}을 열어 {{label:Coach.Notebook.Menu.Export}}를 실행하면 훈련 계획, 자료, 월별 세션 노트, 회고까지 함께 Markdown으로 내보낼 수 있고, 동일한 일일 백업과 복구 옵션도 공유합니다.
