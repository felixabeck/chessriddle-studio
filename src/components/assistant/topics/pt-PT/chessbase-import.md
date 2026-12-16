---
id: chessbase-import
title: Importar bases de dados do ChessBase
summary: Importa uma base de dados ou um arquivo do ChessBase diretamente para uma base de dados do Studio.
source: 82575b7dc213ad38
---

O ChessRiddle Studio importa diretamente bases de dados do ChessBase (`.cbh`, `.2cbh`) e arquivos do ChessBase (`.cbv`, `.cbz`). As variantes, os comentários em todas as línguas, os símbolos, as setas e casas coloridas, as avaliações do motor e as anotações de tempo são importados.

Segue estes passos para importar do ChessBase:
1. Abre [[page:library]], clica em {{label:Library.AddDatabase}} e muda para o separador {{label:Common.Local}}.
2. Escolhe o ficheiro `.cbh` ou `.2cbh` da base de dados, ou um arquivo `.cbv` ou `.cbz`. Também podes largar o ficheiro na janela.
3. Dá um {{label:Common.Name}} à base de dados. Para um arquivo `.cbz`, introduz também a {{label:Databases.Add.ArchivePassword}}.
4. Clica em {{label:Databases.Add.Convert}}.

O Studio lê uma cópia temporária da base de dados e nunca altera os teus ficheiros do ChessBase. Uma base de dados grande como a Mega Database demora algum tempo e precisa de espaço livre em disco para essa cópia.

O Studio não consegue importar bases de dados `.cbone` ou `.cbf`. Guarda-as no ChessBase como base de dados `.cbh`, ou exporta-as como PGN, e importa esse ficheiro. Se escolheres uma delas, o Studio abre a janela {{label:ChessBaseGuide.Title}}.

A base de dados importada aparece em [[page:library]], onde podes explorar as partidas, os jogadores e os torneios ou defini-la como a tua {{label:Databases.Settings.ReferenceDatabase}}. Para levar as tuas partidas para outro lado, exporta a base de dados como PGN.

Os livros de aberturas (`.ctg`) não são importados; o Studio lê-os onde estão e nunca os altera. Adicione um ao explorador de aberturas do tabuleiro com {{label:Board.Database.AddBook}}, ou escolha-o como {{label:Board.Opponent.OpeningBookFile}} quando jogar contra um motor. Mantenha os ficheiros `.ctg`, `.cto` e `.ctb` do livro na mesma pasta.
