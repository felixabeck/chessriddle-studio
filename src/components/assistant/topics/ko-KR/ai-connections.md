---
id: ai-connections
title: Coach 및 AI 연결
summary: Coach를 활성화하기 위해 AI 공급자 또는 로컬 모델 연결하기.
source: 20317703c58b4ebd
---

Coach는 모든 페이지와 보드에서 AI 연결을 사용합니다. 자신의 체스에 관해서도, Studio 사용법에 관해서도 물어보세요. [[settings-category:coach]] ({{label:Settings.AI}})에서 연결을 관리하세요.

연결은 [[page:coach-notebook]] ({{label:Coach.Section.Notebook}})에서 그림으로부터 레슨의 포지션을 읽을 수도 있습니다: 연결마다 한 번 묻는 안내 후에 그림만 전송됩니다.

연결을 추가하려면 [[settings-category:coach]]에서 다음 옵션 중 하나를 선택하세요:
- {{label:Settings.Coach.SignIn.ChatGpt}}: 브라우저에서 ChatGPT 계정으로 로그인합니다. ChatGPT Plus 또는 Pro 요금제가 필요합니다. ChatGPT는 다른 앱에서 무료 계정을 사용할 수 없게 합니다.
- {{label:Settings.Coach.SignIn.Grok}}: 기기 코드를 사용해 Grok으로 로그인합니다(비공식).
- {{label:Settings.Coach.Connections.Add}}: OpenAI 호환 기본 주소와 선택 사항인 API 키를 입력합니다. OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama, LM Studio용 프리셋이 제공됩니다. 코치는 질문할 때마다 내가 쓴 말 외에도 20,000개가 넘는 토큰을 보냅니다. 그래서 Ollama나 LM Studio의 로컬 모델에는 최소 64,000토큰의 컨텍스트 길이가 필요하며, 이는 해당 프로그램에서 설정합니다. 이보다 작으면 질문이 실패하거나 모델이 일부를 보지 못합니다.

키와 로그인 자격 증명은 컴퓨터의 시스템 키링에 저장됩니다. 하나 이상의 연결이 저장되면 {{label:Menu.Help}} 메뉴({{label:Navigation.AskCoach}})와 탐색 줄({{label:Navigation.AskCoach}})에 Coach가 나타납니다.

[[setting:coach-model]] ({{label:Settings.Coach.Model}})에서 연결, 모델 및 추론 강도를 선택하세요. Coach는 이 선택으로 응답합니다. {{label:Coach.Send}} 옆에 있는 모델 버튼은 어떤 모델이 응답하는지 보여주고 같은 선택을 변경하며, {{label:Coach.NewConversation}}이 그 옆에 있습니다.

연결을 검증하고 사용 가능한 모델을 나열하려면 {{label:Settings.Coach.Connection.Check}}을(를), 연결을 제거하려면 {{label:Settings.Coach.Connection.Remove}}을(를) 사용하세요.

분석 보드에서 Coach를 사용하려면:
- {{label:Board.Tabs.Coach}} 탭을 엽니다(또는 {{label:Settings.Keybinds.Actions.COACH_TAB}} 단축키를 누릅니다).
- Coach가 분석 수순을 검증하려면 로컬 체스 엔진이 필요합니다. [[setting:coach-engine]] ({{label:Settings.Coach.Engine}})에서 사용할 엔진을 선택하거나 [[page:engines]] ({{label:SideBar.Engines}})에서 엔진을 설치하세요.
- 보드의 포지션, 대국 전체 또는 훈련에 대해 질문하세요. 코치는 질문에 필요할 때만 엔진으로 포지션을 확인합니다.
- Coach 응답의 수순에 마우스를 올리거나 클릭하면 대국을 바꾸지 않고 미니 보드에서 미리 볼 수 있습니다. 수순 옆의 {{label:Coach.InsertLine}}을(를) 클릭하면 변형 수순으로 삽입됩니다.

코치가 아는 것과 하는 일:
- 코치는 훈련 계획과 자료, 노트북, 훈련 기록과 회고, 검토한 대국을 알고 있으며 훈련, 대국, 성장에 관해 함께 이야기합니다. 레이팅은 읽어 들인 검토 대국 중 사이트와 시간 제한별로 가장 최근의 레이팅 대국을 그 대국의 날짜와 함께 사용하므로 오래된 레이팅은 오래된 것으로 보입니다. 각 훈련 자료에 대해서는 제목, 종류, 영역, 메모, 출처, 시리즈, 상태와 기록한 시간을 알지만 위치는 절대 알지 못하며 자료 자체를 열 수는 없습니다. 자료에 파일을 첨부하면 코치가 파일을 검색하고 질문에 필요한 부분을 읽을 수 있습니다.
- 각 AI 연결마다 코치 안내를 한 번씩 동의하세요. 연결로 첫 질문을 보내면 안내가 열리며, {{label:PersonalCoach.Notice.Accept}}를 클릭하면 질문이 전송됩니다(그전에는 아무것도 전송되지 않습니다). 안내에는 그 연결의 제공자에게 전송되는 항목이 나와 있으며, 같은 목록이 이 페이지 끝에 있습니다. [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}})의 소개 카드에 있는 {{label:PersonalCoach.ShowNotice}}로 미리 안내를 열 수도 있고, 가져오기 대화 상자나 시작한 작업이 아직 동의하지 않은 연결에 대해 안내를 제공할 때도 열 수 있습니다. 연결에서 코치를 중지하려면 [[settings-category:coach]] ({{label:Settings.AI}})에서 해당 연결을 제거하세요. 새 안내 문구로 전송되는 내용이 바뀌면, 다음 질문을 하기 전에 코치가 한 번 더 묻습니다. 소개 카드와 코치 패널이 이를 알려 줍니다.
- 상단 바의 {{label:Navigation.AskCoach}}을(를) 클릭해 분석 보드가 아닌 모든 페이지 옆에서 사이드 패널에 Coach를 열거나, [[page:coach]] ({{label:SideBar.Coach}})를 여세요. 분석 보드에서는 {{label:Navigation.AskCoach}}이(가) 보드의 {{label:Board.Tabs.Coach}} 패널을 엽니다. 그곳에서도 같은 코치, 같은 대화입니다. 코치는 대국도 보고, 엔진으로 수순을 확인하며, 코치의 수순을 변화로 넣을 수 있습니다. 수순을 확인하려면 엔진이 필요합니다. 코치가 대국의 수를 언급하면 그 수를 클릭해 보드를 그 수로 옮길 수 있습니다. 측면 패널 상단의 {{label:Board.SecondWindow.Move}}을(를) 누르면 코치가 두 번째 창으로 이동해 보드나 페이지를 바꿔도 그 자리에 유지됩니다. 질문과 답변은 선택해 복사할 수 있습니다. 대화는 대국이 아니라 창에 속합니다. Studio는 대화를 이 컴퓨터에 저장하므로 다시 시작해도 대화가 다시 열립니다. {{label:Coach.NewConversation}} 옆의 {{label:Coach.Conversations}}에서 날짜별로 정리된 이전 대화를 열거나 이름을 바꾸거나 삭제할 수 있고, 목록이 길면 검색할 수 있습니다. 이전 대화를 열면 지금 열려 있는 대국을 읽습니다.
- 사이드 패널을 처음 열 때 Coach에게 아직 당신에 대한 노트가 없으면, 카드가 Coach가 당신을 알아가도록 제안합니다. {{label:PersonalCoach.Setup.Start}}을(를) 누르면 목표, 시간, 훈련 방식에 대한 몇 가지 짧은 질문이 시작되며 어떤 질문이든 건너뛸 수 있고, 그다음 Coach가 훈련 계획을 제안할 수 있습니다. {{label:PersonalCoach.Setup.NotNow}}은(는) 카드를 치우고, {{label:PersonalCoach.Setup.Button}}은(는) 나중에 질문을 시작합니다.
- [[page:coach]] → {{label:Coach.Section.MyGames}}에서 {{label:Coach.Insights.AskCoach}}는 해당 섹션이 기간과 필터에 따라 보여 주는 대국에서 무엇이 반복되는지 코치에게 묻습니다. 코치는 대국마다 한 줄씩, 최대 100개를 읽습니다. [[page:coach-training]]의 최신 주간 회고와 최신 월간 회고에서 {{label:Coach.Training.Review.Discuss}}로 그 회고를 함께 이야기할 수 있습니다. 둘 다 AI 연결이 있을 때 나타납니다.
- 최근 대국, 특정 상대와의 대국, 특정 오프닝이나 특정 시기의 대국처럼 내가 둔 대국에 대해 코치에게 물어보세요. 코치는 검토한 대국 중에서 찾아 질문에 필요한 대국을 내 주석, 리뷰, 대국 노트와 함께 읽습니다. 작업하는 동안 대국을 훑어보는 중인지, 어떤 대국을 읽는지 표시합니다. 검토한 대국만 찾을 수 있습니다. 충분히 길고, 너무 길지 않으며, 검토 기간 안에 있는 대국입니다. 코치가 답변에서 내 대국을 언급하면 그 옆의 버튼으로 리뷰와 함께 그 대국을 열 수 있습니다.
- 내 대국 중 아직 복기되지 않은 것이 있으면 코치가 그 이유를 알려 줄 수 있고, 대국을 복기해 달라고 요청할 수 있습니다. 한 번에 최대 20개까지, 12개월이 지난 대국도, 자동 복기가 꺼져 있을 때도 가능합니다. 엔진이 이 컴퓨터의 백그라운드에서 다른 대국보다 먼저 복기합니다. 나중에 코치에게 다시 물어보면 결과를 함께 살펴볼 수 있습니다. 직접 둔 대국만 이렇게 복기할 수 있습니다.
- 코치는 나에 대한 기억을 [[page:coach]] → {{label:Coach.Section.Profile}} ({{label:Coach.Profile.Title}})에 보관합니다: 내 프로필과 {{label:Coach.Profile.CoachNotesTitle}}이며, 코치가 스스로 최신 상태로 유지하고 질문할 때마다 읽습니다. 체스 이력도 그곳에 있으며, 코치는 질문에 필요할 때 읽습니다. 요청하거나 함께 이야기한 뒤에는 코치가 내 노트북 항목도 바꾸며, 이런 항목에는 "{{label:Coach.Notebook.Badge.ChangedByCoach}}" 표시가 붙습니다. 또한 내가 보낸 글로 훈련 자료를 만듭니다. 변경을 실행 취소하려면 답변 아래나 {{label:Coach.Profile.CoachNotesTitle}} 아래에서 {{label:Coach.Notebook.Changes.Action.Undo}}를 클릭하세요. [[page:coach]] → {{label:Coach.Section.MyGames}}의 {{label:Coach.WriteAccess.Title}}에서 {{label:Coach.WriteAccess.GameNotes}}이 켜져 있으면 코치는 대국 노트도 직접 씁니다. 내가 쓴 노트에는 내용을 보태고, 내 글은 동의한 경우에만 바꿉니다. 한 답변이 여러 곳을 바꿨다면 {{label:Coach.Notebook.Changes.Action.UndoAll}}로 한꺼번에 되돌릴 수 있습니다.
- 직접 할 수 있는 일은 요청하면 코치가 하며, 요청만으로 충분합니다: 집중 중인 원칙, 보관된 항목, 실수 유형, 노트 항목 삭제, 대국·페이지·트레이너 열기, 연습 세션 시작, 그리고 이 페이지 끝의 목록에 나온 Studio 설정 변경. 그 밖에 코치가 쓸 수 있는 범위는 {{label:Coach.WriteAccess.Title}}의 스위치 세 개로 정해지며, 처음에는 모두 켜져 있습니다. {{label:Coach.WriteAccess.GameComments}} 스위치가 켜져 있는 동안 코치는 요청을 받으면 저장된 대국과 레퍼토리에 코멘트, 변화수, 수 기호를 쓰고, 대국 정보를 바꾸며, 대국, 변화수, 챕터, 레퍼토리 파일을 추가합니다. 대국 노트는 {{label:Coach.WriteAccess.GameNotes}} 스위치가 켜져 있을 때만 삭제하고, 훈련 자료는 {{label:Coach.WriteAccess.Training}} 스위치가 켜져 있을 때만 바꾸거나 삭제합니다. 변경은 되돌릴 수 있지만 새 레퍼토리 파일, 설정, 어떤 대국이 내 것으로 집계되는지는 예외이며, 설정과 내 대국은 직접 되돌립니다. 파일이나 데이터베이스를 삭제하거나, 둔 수를 바꾸거나, 돈을 쓰거나, 자신의 연결과 스위치를 바꾸지 않습니다. AI 연결의 제공자에게 보내는 것 외에 코치가 Studio 밖으로 데이터를 보내는 경우는 하나뿐입니다. 레퍼토리 확인을 요청하면 Studio가 레퍼토리의 포지션을 ChessDB에 보내며, 안내에 동의하기 전에는 아무것도 보내지 않습니다. 레퍼토리 연습, ChessRiddle Training, 오프라인 퍼즐, 엔드게임 트레이너와 좌표 트레이너의 연습 세션을 읽습니다. 다른 이름이나 다른 데이터베이스의 대국이 내 것이라고 말하면, 코치가 [[page:coach]]의 {{label:Coach.YourGames.Title}}에서 이름을 추가하거나 소스를 켭니다. 되돌리려면 그곳에서 직접 바꿉니다. ChessBase 오프닝 북이 어떤 포지션에서 무엇을 제시하는지 물어보세요. 코치는 오프닝 탐색기에 추가한 북({{label:Board.Database.OpeningBooks}})만 읽습니다.
- {{label:Coach.WriteAccess.Title}}에서 {{label:Coach.WriteAccess.Training}}이(가) 켜져 있는 동안에는(처음에는 켜져 있음) 코치가 훈련 계획을 직접 저장합니다. 꺼져 있으면 제안만 하며, 답변 아래의 {{label:PersonalCoach.Proposal.Review}}을(를) 누르면 [[page:coach-training]] ({{label:Coach.Section.Training}})에서 열려 직접 저장할 수 있습니다.
- 답변 아래의 스피커({{label:CoachVoice.Read}})를 클릭하면 답변을 들을 수 있습니다. 처음에는 Studio가 음성 프로그램과 답변 언어의 음성을 다운로드하도록 안내합니다. 아직 음성이 없는 언어도 있습니다. 답변을 저절로 읽는 시점은 [[setting:coach-read-aloud]] ({{label:Settings.Coach.ReadAloud}})에서, 속도는 [[setting:coach-voice-speed]] ({{label:Settings.Coach.VoiceSpeed}})에서 정합니다. 음성은 이 컴퓨터에서 실행됩니다.
- 질문 입력란 옆의 마이크({{label:CoachVoice.Input.Start}})를 클릭하고 질문을 말하세요. 다시 클릭하거나 Enter를 누르면 끝납니다. 녹음은 최대 2분입니다. Studio는 말한 내용을 이 컴퓨터에서 글로 적어 입력란에 넣으며, 거기서 고칠 수 있습니다. 직접 보내기 전에는 전송되지 않습니다. 녹음은 보관되지 않습니다.

**{{label:PersonalCoach.Notice.Title}}**

{{label:PersonalCoach.Notice.EveryQuestion.Title}}:
- {{label:PersonalCoach.Notice.EveryQuestion.Conversation}}
- {{label:PersonalCoach.Notice.EveryQuestion.Pictures}}
- {{label:PersonalCoach.Notice.EveryQuestion.Profile}}
- {{label:PersonalCoach.Notice.EveryQuestion.Notes}}
- {{label:PersonalCoach.Notice.EveryQuestion.Log}}
- {{label:PersonalCoach.Notice.EveryQuestion.Calendar}}
- {{label:PersonalCoach.Notice.EveryQuestion.Materials}}
- {{label:PersonalCoach.Notice.EveryQuestion.Games}}
- {{label:PersonalCoach.Notice.EveryQuestion.Overview}}
- {{label:PersonalCoach.Notice.EveryQuestion.Page}}

{{label:PersonalCoach.Notice.LookUp.Title}}:
- {{label:PersonalCoach.Notice.LookUp.Notebook}}
- {{label:PersonalCoach.Notice.LookUp.Background}}
- {{label:PersonalCoach.Notice.LookUp.Games}}
- {{label:PersonalCoach.Notice.LookUp.Repertoire}}
- {{label:PersonalCoach.Notice.LookUp.RepertoireCheck}}
- {{label:PersonalCoach.Notice.LookUp.PracticeSessions}}
- {{label:PersonalCoach.Notice.LookUp.AccountPuzzles}}
- {{label:PersonalCoach.Notice.LookUp.TrainingOptions}}
- {{label:PersonalCoach.Notice.LookUp.Settings}}
- {{label:PersonalCoach.Notice.LookUp.StudioHelp}}
- {{label:PersonalCoach.Notice.LookUp.OwnGames}}
- {{label:PersonalCoach.Notice.LookUp.Databases}}
- {{label:PersonalCoach.Notice.LookUp.OpeningBooks}}
- {{label:PersonalCoach.Notice.LookUp.File}}
- {{label:PersonalCoach.Notice.LookUp.Engine}}

{{label:PersonalCoach.Notice.Board.Title}}:
- {{label:PersonalCoach.Notice.Board.Position}}
- {{label:PersonalCoach.Notice.Board.Repertoire}}
- {{label:PersonalCoach.Notice.Board.Review}}
- {{label:PersonalCoach.Notice.Board.Engine}}

{{label:PersonalCoach.Notice.OnStart.Title}}:
- {{label:PersonalCoach.Notice.OnStart.Job}}
- {{label:PersonalCoach.Notice.OnStart.ImportNotes}}
- {{label:PersonalCoach.Notice.OnStart.GameNotes}}
- {{label:PersonalCoach.Notice.OnStart.TrackingSheet}}
- {{label:PersonalCoach.Notice.OnStart.Picture}}
- {{label:PersonalCoach.Notice.OnStart.PracticeFeedback}}
