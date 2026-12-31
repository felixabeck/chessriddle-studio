---
id: feedback
title: 피드백, 로그, 저장된 데이터 지우기 및 업데이트
summary: 피드백 보내기, 애플리케이션 로그 열기, 저장된 데이터 다시 불러오기 또는 지우기, 앱 버전 확인 및 업데이트 설치하기.
source: d54fc43e08ba6e57
---

버그를 신고하거나, 기능을 제안하거나, 칭찬을 남기거나, 기타 의견을 개발자에게 직접 전달하려면 [[feedback]] ({{label:Menu.Help.SendFeedback}})을(를) 사용하세요.

탐색 줄의 {{label:Navigation.Feedback}} 버튼 또는 {{label:Menu.Help}} -> {{label:Menu.Help.SendFeedback}}을 통해 언제든지 피드백 양식을 열 수 있습니다.

피드백 양식에서는 유형({{label:Feedback.Type.Bug}}, {{label:Feedback.Type.Suggestion}}, {{label:Feedback.Type.Praise}} 또는 {{label:Feedback.Type.Other}})을 선택하고, 메시지(10~5,000자)를 작성하며, 원할 경우 회신을 받을 이메일 주소를 입력하고, 스크린샷({{label:Feedback.TakeScreenshot}})이나 이미지({{label:Feedback.ChooseImage}})를 첨부할 수 있습니다. 앱 버전과 운영 체제 정보도 메시지와 함께 전송됩니다.

Studio에 문제가 있거나 부족한 기능이 있으면 Coach가 Studio 개발자 Felix에게 보낼 메시지를 준비할 수 있습니다. 메시지는 답변 아래 카드에 표시됩니다. {{label:PersonalCoach.Feedback.Send}}(으)로 보내고, {{label:PersonalCoach.Feedback.Edit}}(으)로 의견 양식에서 바꾸고, {{label:PersonalCoach.Feedback.Decline}}(으)로 거절하세요. 카드에서 전체 메시지를 읽을 수 있으며, 클릭하지 않으면 아무것도 전송되지 않습니다.

문제 해결 도구는 [[settings-category:advanced]] ({{label:Settings.Advanced}})에 있습니다:
- **로그**: [[setting:open-logs]] ({{label:Menu.Help.OpenLogs}})을(를) 열어 애플리케이션 로그 파일이 들어 있는 폴더를 엽니다.
- **새로고침**: [[setting:reload]] ({{label:Menu.View.Reload}})을(를) 열어 애플리케이션 창을 다시 불러옵니다.
- **저장된 데이터 지우기**: [[setting:clear-saved-data]] ({{label:Menu.Help.ClearSavedData}})을(를) 열어 확인 후 설정, 계정 및 엔진 목록, 보드 레이아웃, 상대 준비, 열린 탭을 삭제합니다. 저장되지 않은 변경 사항이 있는 게임은 사라지며, 확인 질문에 그 수가 표시됩니다. PGN 파일, 데이터베이스, 연습 진행 상황은 유지됩니다.

**앱 버전 및 업데이트**:
- 애플리케이션 메뉴의 {{label:Menu.Help}} -> {{label:Menu.Help.About}}에서 설치된 버전, Tauri 버전 및 운영 체제를 확인하세요. 설치된 버전은 [[page:settings]] 맨 아래에도 표시됩니다.
- Studio는 시작 후 자동으로 업데이트를 확인합니다. 업데이트가 있으면 다운로드 여부를 묻는 확인 대화상자가 나타납니다. 그다음 알림에 진행 상황이 표시되고, 업데이트가 준비되면 {{label:Updater.RestartNow}} 버튼이 표시됩니다. Studio는 절대 스스로 다시 시작하지 않습니다. 탭에 저장하지 않은 변경 사항이 있을 수 있으면 버튼을 눌러도 Studio가 다시 시작되지 않습니다. 변경 사항을 저장한 다음 버튼을 다시 누르세요. 버튼을 누르지 않으면 Linux와 macOS에서는 다음에 Studio를 열 때 새 버전이 시작됩니다. Windows에서는 아직 설치되지 않은 상태이므로 그때 Studio가 다시 안내합니다.
