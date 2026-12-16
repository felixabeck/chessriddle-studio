---
id: chessbase-import
title: ChessBase 데이터베이스 가져오기
summary: ChessBase 데이터베이스나 압축 파일을 Studio 데이터베이스로 바로 가져옵니다.
source: 82575b7dc213ad38
---

ChessRiddle Studio는 ChessBase 데이터베이스(`.cbh`, `.2cbh`)와 ChessBase 압축 파일(`.cbv`, `.cbz`)을 바로 가져옵니다. 변화수, 모든 언어의 주석, 기호, 색깔 화살표와 칸, 엔진 평가, 시간 기록이 함께 들어옵니다.

ChessBase에서 가져오려면 다음과 같이 하세요.
1. [[page:library]]를 열고 {{label:Library.AddDatabase}}를 클릭한 뒤 {{label:Common.Local}} 탭으로 이동합니다.
2. 데이터베이스의 `.cbh` 또는 `.2cbh` 파일, 또는 `.cbv`나 `.cbz` 압축 파일을 선택합니다. 파일을 창에 끌어다 놓아도 됩니다.
3. 데이터베이스의 {{label:Common.Name}}을 정합니다. `.cbz` 압축 파일이면 {{label:Databases.Add.ArchivePassword}}도 입력합니다.
4. {{label:Databases.Add.Convert}}를 클릭합니다.

Studio는 데이터베이스의 임시 복사본을 읽으며 ChessBase 파일은 절대 바꾸지 않습니다. Mega Database 같은 큰 데이터베이스는 시간이 걸리고 그 복사본을 위한 여유 디스크 공간이 필요합니다.

Studio는 `.cbone`이나 `.cbf` 데이터베이스를 가져올 수 없습니다. ChessBase에서 `.cbh` 데이터베이스로 저장하거나 PGN으로 내보낸 뒤 그 파일을 가져오세요. 이런 파일을 선택하면 Studio가 {{label:ChessBaseGuide.Title}} 대화 상자를 엽니다.

가져온 데이터베이스는 [[page:library]]에 나타나며, 거기서 대국, 선수, 대회를 살펴보거나 {{label:Databases.Settings.ReferenceDatabase}}로 설정할 수 있습니다. 대국을 다른 곳에서 쓰려면 데이터베이스를 PGN으로 내보내세요.

오프닝 북(`.ctg`)은 가져오지 않습니다. Studio는 북을 있는 자리에서 읽으며 절대 변경하지 않습니다. {{label:Board.Database.AddBook}}로 보드의 오프닝 탐색기에 추가하거나, 엔진과 대국할 때 {{label:Board.Opponent.OpeningBookFile}}로 선택하세요. 북의 `.ctg`, `.cto`, `.ctb` 파일은 한 폴더에 두세요.
