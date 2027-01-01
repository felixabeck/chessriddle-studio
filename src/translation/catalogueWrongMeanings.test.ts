import { expect, test } from "vitest";
import deDECatalogue from "@/translation/de-DE.json";
import enGBCatalogue from "@/translation/en-GB.json";
import frFRCatalogue from "@/translation/fr-FR.json";
import itITCatalogue from "@/translation/it-IT.json";
import nbNOCatalogue from "@/translation/nb-NO.json";
import ptPTCatalogue from "@/translation/pt-PT.json";
import trTRCatalogue from "@/translation/tr-TR.json";
import zhCNCatalogue from "@/translation/zh-CN.json";

interface LocaleFixCheck {
    locale: string;
    catalogue: Record<string, string>;
    expected: Record<string, string>;
}

// Guards the wrong-meaning and spelling/grammar fixes from f-20261230-95 across eight locales.
const localeFixChecks: LocaleFixCheck[] = [
    {
        locale: "it-IT",
        catalogue: itITCatalogue.translation,
        expected: {
            "Common.Cancel": "Annulla",
            "Home.Card.NewRepertoire.Title": "Nuovo repertorio",
            "Board.Database.Local.Result.WhiteWon": "Vittoria bianco",
            "Board.Practice.MakeYourMove": "Esegui mossa sulla scacchiera...",
            "Common.GeneralSettings": "Impostazioni generali",
            "Home.Accounts.EnterUsername": "Inserisci nome utente",
            "RichText.RemoveLink": "Rimuovi link",
        },
    },
    {
        locale: "zh-CN",
        catalogue: zhCNCatalogue.translation,
        expected: {
            "Engines.Settings.NumOfLines": "变化数量",
        },
    },
    {
        locale: "tr-TR",
        catalogue: trTRCatalogue.translation,
        expected: {
            "Settings.Repertoire.Depth.Desc":
                "Bir hamlenin önemli sayılması için gereken en az oyun sayısı",
            "Home.Databases.Empty.Description":
                "Görünüşe göre bu oyuncu için henüz oyun indirmemişsiniz.",
            "Home.Databases.Empty.Title": "Oyun bulunamadı",
            "Settings.Sound.Volume": "Ses düzeyi",
            "Settings.Sound.Volume.Desc": "Genel ses düzeyi",
            "Annotate.Initiative": "İnisiyatif",
            "Board.Tabs.Practice": "Egzersiz",
            "Files.Folder.Practice": "Egzersiz",
            "Puzzle.JumpToNextPuzzleImmediately": "Sonraki bulmacaya direkt geç",
            "Settings.Coordinates": "Koordinatlar",
            "Settings.Coordinates.Desc": "Koordinatları tahtada göster",
        },
    },
    {
        locale: "de-DE",
        catalogue: deDECatalogue.translation,
        expected: {
            "Settings.ConsecutiveArrows.Desc":
                "Zeige mehrere Pfeile für die beste Zugfolge, wenn dieselbe Figur mehrmals zieht",
            "Errors.InvalidTurn": "Ungültige Angabe, wer am Zug ist",
            "Board.Practice.Correct": "Richtig!",
        },
    },
    {
        locale: "fr-FR",
        catalogue: frFRCatalogue.translation,
        expected: {
            "Settings.MoveNotation.Desc": "Choisissez l'affichage des pièces dans la notation",
            "Board.Practice.DeckSynced": "Paquet synchronisé",
            "Board.Practice.Rating": "Note",
            "Annotate.WithIdea": "Avec l'idée",
            "Board.Database.SelectReference": "ajouter une base de données",
            "Board.Practice.Status": "Statut",
            "Common.To": "À",
            "Databases.Player.NoSelection": "Aucun joueur sélectionné",
            "Databases.Settings.MergePlayers.Desc":
                "Remplacer toutes les occurrences du premier joueur avec le deuxième joueur dans la base de données.",
            "Settings.ConsecutiveArrows.Desc":
                "Affiche plusieurs flèches pour la meilleure ligne, si cela implique de déplacer la même pièce plusieurs fois",
            "Settings.Repertoire.Custom": "Personnalisé",
        },
    },
    {
        locale: "pt-PT",
        catalogue: ptPTCatalogue.translation,
        expected: {
            "Board.Practice.Rating": "Avaliação",
            "Training.Motif.skewer": "Espeto",
            "Common.Checkmate": "Xeque-mate",
            "Settings.PieceDest": "Destino das peças",
        },
    },
    {
        locale: "nb-NO",
        catalogue: nbNOCatalogue.translation,
        expected: {
            "Settings.PieceDest": "Mulige felt",
            "Board.Analysis.GeneratingReport": "Lager rapport",
            "Board.Database.Stats": "Statistikk",
            "Databases.Delete.Message": "Er du sikker på at du vil slette databasen?",
            "Databases.Settings.ExportPGN": "Eksporter til PGN",
            "Databases.Settings.RemoveDup": "Fjern duplikater",
            "Engines.Settings.SearchSettings": "Innstillinger for søk",
            "Files.FileType": "Filtype",
            "Settings.Appearance.BoardImage.Desc": "Bakgrunnsbildet til sjakkbrettet",
            "Settings.Appearance.PieceSet.Desc": "Brikker på sjakkbrettet",
            "Settings.Appearance.FontSize": "Skriftstørrelse",
            "Settings.Appearance.PieceSize": "Brikkestørrelse",
            "Settings.PreviewBoard": "Forhåndsvis brett",
            "Settings.AutoPromition": "Automatisk forvandling",
            "Settings.ConsecutiveArrows": "Påfølgende piler",
            "Settings.Coordinates": "Koordinater",
            "Settings.Coordinates.Desc": "Vis koordinater på brettet",
            "Settings.SnapArrows.Desc": "Lås piler til lovlige trekk",
        },
    },
    {
        locale: "en-GB",
        catalogue: enGBCatalogue.translation,
        expected: {
            "Board.Practice.NoPositionForTrain1":
                "There are no positions to practise. Play moves on the board to add them to your repertoire.",
            "Board.Practice.NoPositionsYet": "You haven't added any positions to practise yet.",
        },
    },
];

test.each(localeFixChecks)(
    "$locale catalogue keeps corrected values for wrong-meaning and typo keys",
    ({ catalogue, expected }) => {
        const actual = Object.fromEntries(
            Object.keys(expected).map((key) => [key, catalogue[key]]),
        );
        expect(actual).toEqual(expected);
    },
);

test("pt-PT skewer motif stays distinct from X-Ray and fr-FR TextInput.Desc avoids the Permets typo", () => {
    expect(ptPTCatalogue.translation["Training.Motif.skewer"]).not.toBe(
        ptPTCatalogue.translation["Training.Motif.xRayAttack"],
    );
    expect(frFRCatalogue.translation["Settings.Inputs.TextInput.Desc"]).not.toMatch(/Permets/);
});
