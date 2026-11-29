---
id: coach-training
title: 코치: 나만의 훈련
summary: Studio 안에서 나만의 훈련 계획, 학습 자료, 분 단위 세션 기록, 주간·월간 회고를 모두 로컬에 저장해 내 규칙대로 관리하세요.
source: 8ce16ab7834685f4
---

[[page:coach]] ({{label:SideBar.Coach}})를 열고 [[page:coach-training]] ({{label:Coach.Section.Training}})으로 전환하면 훈련 계획, 학습 자료, 세션 기록, 회고를 한곳에서 관리할 수 있습니다. 여기의 모든 기능은 AI 연결 없이 작동하며, 강제되는 항목이 없고, 어떤 내용도 이 컴퓨터 밖으로 나가지 않습니다.

아직 계획이 없을 때 {{label:Coach.Section.Training}}은 세 가지 선택지가 있는 질문 하나로 시작합니다:
- {{label:Coach.Training.Setup.Suggest}}: 일주일에 훈련할 시간(1~40시간)을 입력하면 Studio가 네 영역(자신의 대국 두기 및 분석, 전술과 수읽기, 오프닝, 엔드게임과 전략)에 3:3:2:2 비율로 나눈 시작 계획과 주간 질문 3개, 월간 질문 3개를 준비합니다. 저장하기 전에 제안의 모든 부분을 수정할 수 있습니다.
- {{label:Coach.Training.Setup.HavePlan}}: 빈 계획 편집기를 열어 나만의 구성을 처음부터 입력합니다.
- {{label:Coach.Training.Setup.NotNow}}: 지금은 설정을 건너뛰고 선택을 기억합니다. 언제든 {{label:Coach.Training.Tab.Plan}} 아래의 {{label:Coach.Training.Plan.StartPlan}}으로 같은 질문으로 돌아갈 수 있습니다.

이 섹션에는 네 가지 보기와 상단의 {{label:Coach.Training.Action.LogSession}} 버튼이 있습니다:
- {{label:Coach.Training.Tab.Week}}: 이번 주(계획에 설정된 시작 요일 기준, 기본값 월요일), 이전·다음 주로 이동하는 화살표, 각 영역의 선택적 주간 목표 옆에 표시되는 기록된 분 막대, 영역 없는 분, 합계와 세션 수, 그리고 최신순 세션 노트를 보여 줍니다. 레이팅, 승패 결과, 연속 기록은 표시되지 않습니다.
- {{label:Coach.Training.Tab.Plan}}: 목표, 자유 메모(휴식일 같은 나만의 규칙을 적는 곳이며 Studio에는 요일별 일정표가 없습니다), 한 주의 시작 요일, 선택적 주간 목표가 있는 훈련 영역, 주간·월간 회고 질문을 보여 줍니다. {{label:Coach.Notebook.Action.Edit}}를 클릭해 무엇이든 바꿀 수 있으며, 영역 이름을 바꾸면 기록된 세션이 유지되고 영역을 제거하면 해당 세션은 영역 없음으로 남습니다.
- {{label:Coach.Training.Tab.Materials}}: 책, 강좌, 퍼즐 모음 등 자료를 선택적 종류, 영역, 위치, 메모와 함께 정리합니다. 웹 주소는 클릭하면 브라우저에서 열리고, 책장 위치 같은 메모는 일반 텍스트로 표시됩니다. {{label:Coach.Training.Materials.Finish}}로 완료 표시를 하고, {{label:Coach.Training.Materials.ShowFinished}}를 켜서 완료된 항목을 보며, {{label:Coach.Training.Materials.Reopen}}으로 다시 열 수 있습니다.
- {{label:Coach.Training.Tab.Reviews}}: 제안된 회고와 저장된 주간·월간 회고를 최신순으로 보여 줍니다.

{{label:Coach.Section.Training}} 어디서나 {{label:Coach.Training.Action.LogSession}}을 클릭하면 Studio 안에서 했든, 책이나 실제 체스판에서 했든 세션을 분 단위로 직접 기록할 수 있습니다. 날짜(기본값 오늘), 분, 선택적 영역, 선택적 미완료 자료, 메모를 입력하고 나중에 수정하거나 삭제하세요.

주간 및 월간 회고는 제안될 뿐 강요되지 않습니다:
- [[page:coach]]를 열면 Studio는 가장 최근에 끝난 주 또는 가장 최근에 끝난 달력 월이 아직 회고되거나 건너뛰어지지 않았고, 계획이 있거나 그 기간에 기록된 세션이 있는지 확인합니다. 항상 직전에 끝난 기간 하나만 제안되며 밀린 목록은 쌓이지 않고 [[page:coach]] 밖에서는 아무것도 표시되지 않습니다.
- 회고를 쓰지 않고 넘기려면 {{label:Coach.Training.Review.Skip}}을 선택하고, 회고를 시작하면 질문 옆에 세 가지 사실 블록이 표시됩니다: {{label:Coach.Training.Review.Facts.Training}}(목표 대비 기록된 분), {{label:Coach.Training.Review.Facts.OwnGames}}(로컬 검토 캐시의 검토된 대국 수와 유형별 실수), {{label:Coach.Training.Review.Facts.GameNotes}}(노트 수, 분류별 배운 점, 지켜지거나 어긴 원칙 수).
- 월간 회고에는 {{label:Coach.Training.Review.RatingsTitle}}도 포함되어 래피드나 오프라인 레이팅 등을 직접 입력할 수 있으며, 이전 월간 회고의 레이블과 최대 6개의 이전 값이 나란히 표시됩니다. 값을 비워 두면 저장 시 해당 줄은 제외됩니다.
- 회고는 저장 당시 표시된 사실을 그대로 보관합니다. 나중에 회고를 수정해도 답변과 레이팅만 바뀌고 저장된 사실은 다시 쓰이지 않으며, {{label:Common.Delete}}는 삭제 전 한 번 확인을 묻습니다.

훈련 기능은 [[page:coach-notebook]] ({{label:Coach.Section.Notebook}})과 같은 로컬 데이터베이스를 사용합니다. 노트북 섹션의 {{label:Coach.Notebook.Menu.Label}}을 열어 {{label:Coach.Notebook.Menu.Export}}를 실행하면 훈련 계획, 자료, 월별 세션 노트, 회고까지 함께 Markdown으로 내보낼 수 있고, 동일한 일일 백업과 복구 옵션도 공유합니다.
