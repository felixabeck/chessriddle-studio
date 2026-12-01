---
id: ai-connections
title: Coach 및 AI 연결
summary: 분석 보드의 Coach와 Assistant를 활성화하기 위해 AI 공급자 또는 로컬 모델 연결하기.
source: 0fc7978f3ef381f3
---

AI 연결은 분석 보드의 Coach와 Assistant 모두에 사용됩니다. [[settings-category:coach]] ({{label:Settings.AI}})에서 연결을 관리하세요.

연결은 [[page:coach-notebook]] ({{label:Coach.Section.Notebook}})에서 그림으로부터 레슨의 포지션을 읽을 수도 있습니다: 연결마다 한 번 묻는 안내 후에 그림만 전송됩니다.

연결을 추가하려면 [[settings-category:coach]]에서 다음 옵션 중 하나를 선택하세요:
- {{label:Settings.Coach.SignIn.ChatGpt}}: 브라우저에서 ChatGPT 계정으로 로그인합니다.
- {{label:Settings.Coach.SignIn.Grok}}: 기기 코드를 사용해 Grok으로 로그인합니다(비공식).
- {{label:Settings.Coach.Connections.Add}}: OpenAI 호환 기본 주소와 선택 사항인 API 키를 입력합니다. OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama, LM Studio용 프리셋이 제공됩니다.

키와 로그인 자격 증명은 컴퓨터의 시스템 키링에 저장됩니다. 하나 이상의 연결이 저장되면 {{label:Menu.Help}} 메뉴({{label:Menu.Help.Assistant}})와 탐색 줄({{label:Navigation.Assistant}})에 Assistant가 나타납니다.

[[setting:coach-model]] ({{label:Settings.Coach.Model}})에서 연결, 모델 및 추론 강도를 선택하세요. Coach와 Assistant는 모두 이 하나의 선택으로 응답합니다. 두 패널 모두에서 {{label:Coach.Send}} 옆에 있는 모델 버튼은 어떤 모델이 응답하는지 보여주고 같은 선택을 변경하며, {{label:Coach.NewConversation}}이 그 옆에 있습니다.

연결을 검증하고 사용 가능한 모델을 나열하려면 {{label:Settings.Coach.Connection.Check}}을(를), 연결을 제거하려면 {{label:Settings.Coach.Connection.Remove}}을(를) 사용하세요.

분석 보드에서 Coach를 사용하려면:
- {{label:Board.Tabs.Coach}} 탭을 엽니다(또는 {{label:Settings.Keybinds.Actions.COACH_TAB}} 단축키를 누릅니다).
- Coach가 분석 수순을 검증하려면 로컬 체스 엔진이 필요합니다. [[setting:coach-engine]] ({{label:Settings.Coach.Engine}})에서 사용할 엔진을 선택하거나 [[page:engines]] ({{label:SideBar.Engines}})에서 엔진을 설치하세요.
- 현재 포지션에 대해 질문하세요. 특정 연결로 첫 메시지를 보내기 전에 Studio는 전송되는 항목(포지션, 현재 대국 PGN, 엔진 분석, 선택한 경우 참조 데이터베이스 수 통계, 일치하는 레퍼토리 수순)을 나열한 안내를 표시합니다.
- Coach 응답의 수순에 마우스를 올리거나 클릭하면 대국을 바꾸지 않고 미니 보드에서 미리 볼 수 있습니다. 수순 옆의 {{label:Coach.InsertLine}}을(를) 클릭하면 변형 수순으로 삽입됩니다.

개인 Coach를 사용하려면:
- 개인 Coach는 훈련 계획과 자료, 노트북, 훈련 기록과 회고, 검토한 대국을 알고 있으며 훈련, 대국, 성장에 관해 함께 이야기합니다. 레이팅은 읽어 들인 검토 대국 중 사이트와 시간 제한별로 가장 최근의 레이팅 대국을 그 대국의 날짜와 함께 사용하므로 오래된 레이팅은 오래된 것으로 보입니다. 각 훈련 자료에 대해서는 제목, 종류, 영역, 메모, 완료 여부와 기록한 시간을 알지만 위치는 절대 알지 못하며 자료 자체를 열 수는 없습니다. 자료에 파일을 첨부하면 Coach가 파일을 검색하고 질문에 필요한 부분을 읽을 수 있습니다.
- [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}})의 소개 카드나 사이드 패널의 {{label:PersonalCoach.Title}} 모드에서 {{label:PersonalCoach.TurnOn}}을(를) 눌러 AI 연결별로 켜세요. [[settings-category:coach]] ({{label:Settings.AI}}) → [[setting:coach-personal]] ({{label:Settings.Coach.PersonalCoach}})에서 연결별로 끌 수 있습니다.
- 켜기 전에 Studio는 각 질문이 해당 연결 공급자에게 보내는 항목(질문과 현재 대화, Coach의 노트, 훈련 계획, 집중 원칙, 세션별 자료가 포함된 훈련 기록 및 회고, 메모·완료 여부·기록된 시간이 포함된 훈련 자료, Coach가 조회하는 노트북 항목과 대국 노트, 날짜·결과·상대 이름·양쪽 레이팅·대국 장소(Lichess, Chess.com 또는 기타)와 사이트 및 시간 제한별 최신 레이팅이 포함된 검토 대국 요약, 열려 있는 페이지가 보여 주는 내용)을 안내합니다. Studio는 매 질문마다 열려 있는 페이지의 내용을 Coach에게 알립니다. 분석 보드에서 질문하면 질문에 국면, 당신의 주석이 있는 대국, 레퍼토리 파일이 그 국면에서 두는 수, 대국 리뷰와 대국 노트, 그리고 엔진과 이 컴퓨터의 참조 데이터베이스가 그 국면에 대해 말하는 내용도 함께 보냅니다. 내가 둔 대국에 대해 물으면 코치가 검토한 대국 중에서 해당 대국을 찾으며, 이때 질문은 그 대국의 수, 그 안의 내 주석, 리뷰와 그 대국의 대국 노트도 함께 보냅니다. 노트북으로 메모를 가져오면 읽기를 시작하는 즉시 그 텍스트가 부분별로 해당 제공자에게 전송됩니다. 주석을 단 게임을 게임 노트로 읽어 들이면, 선택한 각 게임이 읽기를 시작하는 즉시 내 코멘트와 함께 한 번에 한 게임씩 해당 제공자에게 전송됩니다. 가져온 문서의 그림에서 포지션을 읽도록 요청하면 그 그림이 해당 제공자에게 전송됩니다. 질문에 훈련 자료에 첨부한 파일이 필요하면 Coach가 그 파일의 일부를 읽고, 그 부분이 파일 이름과 함께 그 제공업체로 전송됩니다.
- 켜고 나면 상단 바의 {{label:Navigation.AskCoach}}을(를) 클릭해 분석 보드가 아닌 모든 페이지 옆에서 사이드 패널을 {{label:PersonalCoach.Title}} 모드로 열거나(상단 전환기로 {{label:PersonalCoach.Title}}와(과) {{label:Assistant.Title}}를 전환), [[page:coach]] ({{label:SideBar.Coach}})를 여세요. 분석 보드에서는 {{label:Navigation.AskCoach}}이(가) 포지션에 답하는 보드의 {{label:Board.Tabs.Coach}} 패널을 엽니다. 그곳에서도 같은 코치, 같은 대화입니다. 코치는 대국도 보고, 엔진으로 수순을 확인하며, 코치의 수순을 변화로 넣을 수 있습니다. 보드에서는 엔진이 필요합니다. 대화는 대국이 아니라 창에 속하며 다시 시작하면 사라집니다. {{label:Board.Tabs.Coach}} 패널이 예전에 탭과 함께 저장한 대화는 개인 코치를 끄면 다시 나타납니다.
- [[page:coach]] → {{label:Coach.Section.MyGames}}에서 {{label:Coach.Insights.AskCoach}}는 해당 섹션이 기간과 필터에 따라 보여 주는 대국에서 무엇이 반복되는지 코치에게 묻습니다. 코치는 대국마다 한 줄씩, 최대 100개를 읽습니다. [[page:coach-training]]의 최신 주간 회고와 최신 월간 회고에서 {{label:Coach.Training.Review.Discuss}}로 그 회고를 함께 이야기할 수 있습니다. 둘 다 개인 코치를 켠 경우에만 나타납니다.
- 최근 대국, 특정 상대와의 대국, 특정 오프닝이나 특정 시기의 대국처럼 내가 둔 대국에 대해 코치에게 물어보세요. 코치는 검토한 대국 중에서 찾아 질문에 필요한 대국을 내 주석, 리뷰, 대국 노트와 함께 읽습니다. 작업하는 동안 대국을 훑어보는 중인지, 어떤 대국을 읽는지 표시합니다. 검토한 대국만 찾을 수 있습니다. 충분히 길고, 너무 길지 않으며, 검토 기간 안에 있는 대국입니다.
- Coach는 [[page:coach-notebook]] ({{label:Coach.Section.Notebook}})의 {{label:Coach.Notebook.Tab.CoachNotes}} 탭에 "{{label:Coach.Notebook.Badge.WrittenByCoach}}" 표시와 함께 노트를 기록합니다. 답변 아래나 {{label:Coach.Notebook.Tab.CoachNotes}}에서 {{label:Coach.Notebook.Changes.Action.Undo}}을(를) 클릭해 변경을 되돌릴 수 있습니다.
- 훈련 계획은 제안만 하며, 답변 아래의 {{label:PersonalCoach.Proposal.Review}}을(를) 누르면 [[page:coach-training]] ({{label:Coach.Section.Training}})에서 열려 직접 저장할 수 있습니다. 대화는 창을 닫으면 보관되지 않습니다.
