---
id: puzzles
title: पहेलियाँ और टैक्टिक्स का प्रशिक्षण
summary: ChessRiddle के ऑनलाइन प्रशिक्षण या ऑफ़लाइन पहेली डेटाबेस से टैक्टिक्स हल करें।
source: 2d4ef8ea80d2d71b
---

पहेलियाँ हल करना शुरू करने के लिए [[page:new-tab]] खोलें और {{label:Home.Card.Puzzle.Title}} पर क्लिक करें।

जब ChessRiddle प्रशिक्षण उपलब्ध हो, तो पहेली पैनल के ऊपर स्रोत के चयन से आप {{label:Puzzle.Source.ChessRiddle}} और {{label:Puzzle.Source.Offline}} के बीच बदल सकते हैं (या सीधे ऑफ़लाइन पहेलियों पर जाने के लिए {{label:Puzzle.Source.UseOffline}} पर क्लिक करें)। इसी चयन में {{label:Puzzle.Source.Lessons}} भी है, और यह तब भी दिखता है जब ChessRiddle प्रशिक्षण उपलब्ध न हो।

**{{label:Puzzle.Source.ChessRiddle}}** के लिए जुड़ा हुआ ChessRiddle खाता चाहिए (आप उसे सीधे पहेली पैनल से या [[page:accounts]] पर जोड़ सकते हैं):
- मोड के मेनू में {{label:Training.Tactics}}, {{label:Training.Positional}}, {{label:Training.Mixed}} या {{label:Training.Mistakes}} चुनें। पोज़िशनल पहेली में ठीक एक चाल होती है।
- {{label:Training.Mixed}} में पहले तय करें कि पहेली टैक्टिकल है या पोज़िशनल। गलत अनुमान से प्रयास गलत माना जाता है। सेटिंग्स में {{label:Training.Settings.PositionalPercentage}} तय करता है कि कितनी मिश्रित पहेलियाँ पोज़िशनल हों।
- तीन मोड बोर्ड को मन में देखने का अभ्यास कराते हैं। आपको जो चाहिए, वह प्रशिक्षण वाले स्तंभ के नीचे के पैनल में है, जहाँ आपके जवाब भेजने के बाद इंजन दिखता है।
  - {{label:Training.PreMoves}}: पैनल अभी-अभी खेली गई चालें दिखाता है, लेकिन बोर्ड पर उनसे पहले की स्थिति रहती है। उन चालों के बाद बनने वाली स्थिति को हल करें।
  - {{label:Training.Pieceless}}: बोर्ड खाली रहता है और पैनल मोहरों की सूची दिखाता है। {{label:Training.ShowPieces}} उन्हें बोर्ड पर दिखाता है।
  - {{label:Training.OpeningBlunder}}: {{label:Training.OpeningMoves}} की सूची में एक चाल आपके प्रतिद्वंद्वी की गलती थी। उसे चुनें, फिर उसका खंडन डालें। {{label:Training.ShowOpeningMoves}} से बोर्ड सूची के साथ चलता है। सूची के ऊपर {{label:Training.Opening.All}} से आप केवल एक ओपनिंग या वेरिएशन का अभ्यास कर सकते हैं।
  - पैनल के ऊपरी भाग में {{label:Training.Voice.TurnOn}} से एक आवाज़ चालें या मोहरे पढ़कर सुनाती है। `Space` उसे चलाता और रोकता है। जब तक आप कोई चाल नहीं डालते, तीर वाली कुंजियाँ सूची में आगे-पीछे ले जाती हैं।
  - मोहरे या चालें दिखाने, या संकेत माँगने से वह प्रयास रेटिंग में नहीं गिना जाता।
- {{label:Training.Evaluation.Mode}} में आप कोई चाल नहीं चलते। बोर्ड के बगल की पट्टी या पैनल की संख्या से -5 से +5 तक इंजन के मूल्यांकन का अनुमान लगाएँ। प्लस का मतलब है कि सफ़ेद बेहतर है। आपका अनुमान असली मान से 40% तक, और हमेशा 0.7 प्यादे तक अलग हो सकता है। {{label:Training.Settings.ShowMoves}} का यहाँ रेटिंग पर असर नहीं पड़ता।
- {{label:Training.Conversion.Mode}} में आप साफ़ तौर पर बेहतर हैं, {{label:Training.Resistance.Mode}} में आपकी स्थिति कमज़ोर है। सबसे मज़बूत चाल खोजें। दोनों में ठीक एक चाल होती है, जो सर्वोत्तम चाल से 1 प्यादे तक कमज़ोर हो सकती है, और दोनों आपकी पोज़िशनल रेटिंग में गिने जाते हैं।
- पोज़िशनल पहेली के बाद, या {{label:Training.Evaluation.Mode}}, {{label:Training.Conversion.Mode}} या {{label:Training.Resistance.Mode}} की पहेली के बाद, {{label:Training.Explanation.Title}} शब्दों में बताता है कि हल क्यों काम करता है, अगर chessriddle.com पर उसका पाठ हो। बोर्ड पर देखने के लिए उसके बगल की चाल पर क्लिक करें। टैक्टिकल पहेली के बाद व्याख्या तभी दिखती है जब आपकी पहली चाल गलत थी या आपने कोई चाल डाले बिना {{label:Training.ShowSolution}} चुना।
- बोर्ड पर दोनों पक्षों की चालें डालें, फिर अपनी लाइन भेजें।
- AI कनेक्शन के साथ {{label:Training.CoachFeedback}} कोच को आपके मौजूदा दौर की पहेलियाँ देखने देता है। वह आपकी भेजी हुई हर लाइन और पहेली में चूकने का कारण देखता है। हर पहेली के बाद आप एक छोटा नोट लिख सकते हैं: गलत होने पर {{label:Training.Note.Title}}, हल होने पर {{label:Training.Note.Add}}, या `N` दबाएँ। सेटिंग्स में {{label:Training.Settings.AskNote}} चालू हो, तो गलत पहेली के बाद आगे बढ़ने पर नोट अपने आप खुलता है; {{label:TrainingRun.Skip}} बिना नोट के आगे बढ़ता है। नोट सहेजने से कोच शुरू नहीं होता। आपके कहने पर कोच भी ऐसा नोट लिख, बदल या हटा सकता है। जब चाहें, उससे एक सप्ताह या किसी और अवधि के अपने प्रशिक्षण पर नज़र डालने को कहें: उसे पिछली अवधि के साथ आपके परिणाम, आपके सभी नोट और वे पहेलियाँ मिलती हैं जिनमें आप चूके। ChessRiddle खाता जुड़ा होने पर वे पहेलियाँ भी इसमें शामिल हैं जो आपने chessriddle.com पर, ऐप में या किसी दूसरे कंप्यूटर के Studio में हल कीं। रेटेड द्वंद्व भी गिने जाते हैं, समाप्त हो चुके अरीना अलग दिखाए जाते हैं, और Riddle Streak तथा बिना रेटिंग वाले द्वंद्व शामिल नहीं होते। जब कोच आपकी किसी पहेली का नाम ले, तो उसे विश्लेषण बोर्ड पर खोलने के लिए उसके नंबर पर क्लिक करें।
- {{label:Training.Settings.Difficulty}}, {{label:Training.Settings.Motif}}, {{label:Training.Settings.ShowSolutionLength}}, {{label:Training.Settings.ShowTimer}} और {{label:Training.Settings.TimerMode}} चुनने के लिए {{label:Training.Settings.Title}} पर क्लिक करें।
- प्रशिक्षण के कीबोर्ड शॉर्टकट देखने के लिए {{label:Training.Shortcuts.Title}} पर क्लिक करें (या `?` दबाएँ)।

**{{label:Puzzle.Source.Offline}}** [[setting:puzzles-directory]] में रखे स्थानीय पहेली डेटाबेस का उपयोग करता है:
- डेटाबेस का ड्रॉप-डाउन खोलें और कैटलॉग से पहेली डेटाबेस डाउनलोड करने के लिए {{label:Common.AddNew}} चुनें, या स्थानीय फ़ोल्डर चुनने के लिए {{label:Puzzle.ChooseLocalFolder}} पर क्लिक करें।
- {{label:Puzzle.RatingRange}} तय करने, {{label:Puzzle.Theme}} के अनुसार फ़िल्टर करने, और {{label:Puzzle.Progressive}}, {{label:Puzzle.HideRating}}, {{label:Puzzle.JumpToNextPuzzleImmediately}} और {{label:Puzzle.TrackPuzzleTime}} चालू या बंद करने के लिए {{label:SideBar.Settings}} (गियर आइकन) पर क्लिक करें।
- {{label:Training.ReplyLabel}} ({{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}} या {{label:Training.Reply.Slow}}) तय करता है कि Studio आपकी चाल के बाद प्रतिद्वंद्वी का जवाब खेलने से पहले कितनी देर रुकता है। यह वही सेटिंग है जो अंतिम खेल टैब में है।
- चुने हुए पहेली डेटाबेस को {{label:Puzzle.DeleteDatabase}} से हटाएँ।
- AI कनेक्शन के साथ आपका निजी कोच हर पहेली का पहला परिणाम पढ़ सकता है: आपकी खेली गई चालें, संकेत या दिखाया गया हल, और समय।

**{{label:Puzzle.Source.Lessons}}** आपकी नोटबुक के उन पाठों का फ़्लैशकार्ड की तरह अभ्यास कराता है जिनमें कोई स्थिति है:
- बोर्ड केवल स्थिति और चाल चलने वाला पक्ष दिखाता है; पाठ का शीर्षक तब तक छिपा रहता है जब तक आप उसे न दिखाएँ।
- स्थिति पर अच्छी तरह सोचें, फिर एक चाल चलें। उसके बाद बोर्ड तब तक बंद रहता है जब तक आप {{label:LessonTraining.Reveal}} पर क्लिक नहीं करते। जिस पाठ में चालों की लाइन नहीं है, वह सीधे {{label:LessonTraining.Reveal}} पर जाता है।
- दिखाने के बाद आप शीर्षक, अपना नोट और सहेजी हुई लाइन देखते हैं, जिसमें आपकी चाल वेरिएशन के रूप में होती है, और यह भी कि आपकी चाल पाठ वाली चाल थी या नहीं। बोर्ड फिर खुल जाता है और इंजन शुरू होता है।
- {{label:Board.Practice.Again}}, {{label:Board.Practice.Hard}}, {{label:Board.Practice.Good}} या {{label:Board.Practice.Easy}} से खुद को आँकें, या 1 से 4 दबाएँ। जो पाठ आपको आते हैं, वे कम बार लौटते हैं; {{label:Board.Practice.Again}} वाला पाठ इसी सत्र में बाद में फिर आता है।
- ऊपर {{label:LessonTraining.AllGroups}} या अपने पाठों का कोई एक समूह चुनें।
