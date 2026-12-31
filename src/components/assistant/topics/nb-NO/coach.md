---
id: coach
title: Trener: dine partier og innsikt
summary: Analyser egne partier automatisk i bakgrunnen med din lokale motor, følg mønstre på tvers av partier, og vis lagrede analyser uten å kjøre motoren på nytt.
source: 3f71943342a1c917
---

Åpne [[page:coach]] ({{label:SideBar.Coach}}) fra den festede lenken i toppfeltet for å gå gjennom dine egne partier og følge mønstre på tvers av dem. Gjennomgangen kjører lokalt med din egen sjakkmotor, og partiene og gjennomgangene dine blir på denne datamaskinen. Noe går til en KI-leverandør bare når du bruker en KI-tilkobling. Emnet «Coach og KI-tilkoblinger» viser hva som sendes.

I et mindre vindu har {{label:Coach.Section.MyGames}} tre faner: {{label:Coach.Insights.Title}}, {{label:Coach.Games.Title}} og {{label:Coach.Games.SetupTab}}. Et bredt vindu viser alt side om side.

Under {{label:Coach.YourGames.Title}} kombinerer Studio dine tilkoblede Lichess-, Chess.com- eller alias-kontoer fra [[page:accounts]] med spillernavn du legger inn med {{label:Coach.YourGames.AddName}}. Kontosamlinger og kontodatabaser tas med automatisk; andre samlinger eller databaser i biblioteket kan slås av og på som partikilder. Et parti regnes som ditt når nøyaktig én spiller samsvarer med et av navnene dine, og partier uten treff gir et varsel om å legge til et navn.

Under {{label:Coach.Status.Title}} er bakgrunnsanalyse på som standard og går gjennom ett parti om gangen mens Studio er åpent:
- Velg en lokal sjakkmotor på [[page:engines]] ({{label:SideBar.Engines}}) hvis ingen er installert ennå.
- Bakgrunnsanalysen pauser automatisk mens du kjører en manuell partirapport. Du kan også bruke {{label:Coach.Status.Pause}} og {{label:Coach.Status.Resume}} når som helst.
- Slå av automatisk analyse med [[setting:background-review-enabled]] ({{label:Settings.BackgroundReview.Enabled}}), her eller under [[settings-category:analysis]].
- Som standard analyserer Studio partier fra de siste 12 månedene, nyeste først. Slå på [[setting:background-review-include-older]] ({{label:Settings.BackgroundReview.IncludeOlder}}) for også å ta med eldre partier.
- [[setting:background-review-strength]] bestemmer hvor lenge motoren regner på hver stilling: {{label:Settings.BackgroundReview.Strength.Quick}} eller {{label:Settings.BackgroundReview.Strength.Own}}, som bruker grensen du sist valgte for en rapport. Det gjelder partier som analyseres etter det; en sterkere analyse tar lengre tid.

Treneren kan kontrollere repertoaret ditt med ChessDB, en offentlig database med vurderte stillinger. Be om det, og si hvilket repertoar den skal kontrollere og fra hvilket tap et trekk betyr noe for deg. Studio spør da ChessDB i bakgrunnen om hver stilling der du er i trekket, omtrent én i sekundet. Første gang viser det deg hva som sendes, og ingenting sendes før du godtar. En linje i trenerpanelet og på denne siden viser hvor langt kontrollen er kommet, med {{label:Coach.Status.Pause}} og {{label:Common.Stop}}. Spør deretter treneren hva den fant: Den nevner trekkene med lenker til stillingene og kan la motoren din se på de alvorlige tilfellene. Fortell den hvilke trekk du spiller med vilje: De kommer bare tilbake når vurderingen blir klart dårligere.

Treneren kan la motoren din se på en hvilken som helst stilling, på alle sider. Den kan også utføre en stor oppgave på egen hånd, for eksempel oversette kommentarene i et helt repertoar, legge til forklaringer eller legge til varianter i mange partier. Be om det i chatten, og si hvilke kapitler eller partier du mener. Treneren starter da et oppdrag: Mens Studio er åpent, arbeider den i bakgrunnen med ett kapittel eller parti etter det andre, og du trenger ikke be den om å fortsette. Oppdraget endrer bare disse kapitlene og partiene, bare på den måten du ba om, og aldri trekkene som ble spilt. En linje i trenerpanelet og på denne siden viser hvor langt det er kommet, med {{label:Coach.Status.Pause}}, {{label:Coach.Status.Resume}} og {{label:Common.Stop}}. Etter en omstart fortsetter oppdraget. Et kapittel eller parti med ulagrede endringer venter til du lagrer dem, og din egen bruk av motoren går først. Når grensen for AI-abonnementet ditt er nådd, settes oppdraget på pause og husker hvor det var. Til slutt viser linjen hva som ble utelatt. Når oppdraget er på pause eller ferdig, angrer {{label:Coach.Notebook.Changes.Action.UndoAll}} det som ble endret, unntatt i kapitler og partier som er endret igjen siden.

Under {{label:Coach.Insights.Title}} kan du filtrere etter vindu (siste 30 partier, siste 100 partier eller siste 12 måneder), betenkningstid og farge for å se:
- Samlet nøyaktighet og nøyaktighet per partifase (åpning, midtspill, sluttspill).
- Feil per parti etter type og etter fase.
- Hvor ofte partier har klokketider, kommer i tidsnød og har feil begått i tidsnød.
- Hvor ofte du forlot repertoaret ditt først og de vanligste avvikspunktene. Klikk på et avvikspunkt for å vise stillingen i repertoaret ditt eller åpne et av partiene som avvek der. Brettet viser stillingen før trekket som avviker.

Det kreves minst 5 samsvarende analyserte partier før tall vises, og endringer sammenlignet med forrige vindu vises når begge vinduer har nok partier. Rating, vinnerrater og partiresultater vises ikke i Innsikt.

Under {{label:Coach.Games.Title}} lister Studio opp inntil 50 av de nyeste analyserte partiene dine. Klikk på en rad for å åpne partiet på analysebrettet med fanen {{label:Board.Analysis.Report}} fremme.

Når du åpner et parti der trekkene samsvarer med en lagret analyse, åpnes analysen av seg selv uten å kjøre motoren igjen: {{label:Board.Analysis.Report}} viser den, og vurderingene og trekktegnene står i notasjonen slik du har valgt i [[setting:review-marks]]. Den vises bare, lagres aldri i partiet, og dine egne tegn blir stående.
