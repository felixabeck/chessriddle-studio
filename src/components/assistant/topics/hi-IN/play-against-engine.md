---
id: play-against-engine
title: इंजन के ख़िलाफ़ खेलना
summary: स्थानीय इंजन या किसी दूसरे इंसान के ख़िलाफ़ बाजी सेट करें, समय नियंत्रण और ओपनिंग बुक तय करें, और किसी भी स्थिति से खेलें।
source: 99ededc7612811bf
---

बाजी शुरू करने के लिए [[page:new-tab]] खोलें और {{label:Home.Card.PlayChess.Button}} पर क्लिक करें। आप विश्लेषण बोर्ड की किसी भी स्थिति से भी खेल सकते हैं: बोर्ड की ऊपरी पट्टी में {{label:Board.Action.PlayFromHere}} पर क्लिक करें या नोटेशन में किसी चाल पर राइट-क्लिक करें।

बाजी शुरू करने से पहले:
- हर पक्ष के लिए {{label:Board.Opponent.Human}} (नाम के साथ) या {{label:Common.Engine}} चुनें ([[page:engines]] से इंस्टॉल किया हुआ इंजन चुनें और इस बाजी के लिए उसके UCI विकल्प बदलें)।
- सफ़ेद और काला आपस में बदलने के लिए {{label:Board.Action.ChangeColors}} पर क्लिक करें।
- {{label:Board.Opponent.TimeSettings}} में इंसान वाला पक्ष {{label:GoMode.Time}} ({{label:GoMode.Time}} और {{label:Board.Opponent.Increment}} के साथ) या {{label:Board.Opponent.Unlimited}} चुनता है। इंजन वाला पक्ष {{label:Board.Opponent.PerMove}} चुनता है, जिसमें वह हर चाल पर तय समय तक सोचता है (3 सेकंड, जब तक आप इसे न बदलें; इसकी जगह गहराई या नोड की संख्या भी हो सकती है), या {{label:Board.Opponent.Clock}}, जिसमें वह इंसान की तरह घड़ी के साथ खेलता है। जब दोनों पक्ष घड़ी के साथ खेलते हैं, तो {{label:Board.Opponent.SameTimeControl}} उनके समय बराबर रखता है: एक पक्ष का समय बदलने पर दूसरे का भी बदल जाता है। जब कोई इंजन {{label:Board.Opponent.PerMove}} खेलता है, तब यह विकल्प छिपा रहता है, क्योंकि वह इंजन अपना अलग समय रखता है।
- इंजन वाले पक्ष के लिए {{label:Board.Opponent.Strength}} में {{label:Board.Opponent.FullStrength}} या {{label:Board.Opponent.LimitedStrength}} मिलता है। {{label:Board.Opponent.LimitedStrength}} में एक स्लाइडर तय करता है कि इंजन किस रेटिंग पर खेले, जैसे लगभग 1500 Elo। यह केवल उन इंजनों के लिए दिखता है जो ताकत सीमित करना जानते हैं, जैसे Stockfish। इंजन के CPU थ्रेड और हैश का आकार {{label:Board.Opponent.AdvancedSettings}} में हैं। Maia की कोई पूरी ताकत नहीं होती: उसका स्लाइडर उस इंसान की Lichess रेटिंग तय करता है जिसकी तरह वह खेलता है।
- चाहें तो {{label:Board.Opponent.EnableOpeningBook}} पर सही का निशान लगाएँ, {{label:Board.Opponent.OpeningBookFile}} चुनें और {{label:Board.Opponent.OpeningBookMaxPlies}} तय करें। PGN या EPD बुक खेल को एक यादृच्छिक शुरुआत देती है; यदि आप अपनी स्थिति या अपनी चालों से शुरू करते हैं, तो उसका उपयोग नहीं होता।
- अगर आप अपनी बनाई स्थिति से खेलना चाहते हैं, तो शुरू करने से पहले बोर्ड की ऊपरी पट्टी के {{label:Board.Action.More}} मेनू में {{label:Board.Action.EditPosition}} का उपयोग करें (या `E` दबाएँ)।
- शुरू करने के लिए {{label:Board.Opponent.StartGame}} पर क्लिक करें।

बाजी के दौरान:
- जब आप इंसान के रूप में इंजन के ख़िलाफ़ खेलते हैं, तब प्री-मूव चालू रहते हैं।
- अपनी पिछली चाल वापस लेने के लिए बोर्ड की ऊपरी पट्टी में {{label:Board.Action.TakeBack}} का उपयोग करें।
- बाजी समाप्त करने के लिए {{label:Board.Opponent.Resign}} (या इंजन बनाम इंजन मुकाबले में {{label:Board.Opponent.Abort}}) पर क्लिक करें।
- टैब को विश्लेषण मोड में बदलने के लिए कभी भी {{label:Board.Analysis.Analyze}} पर, या इंजन के लॉग देखने के लिए {{label:Board.Analysis.Logs}} पर क्लिक करें।
- बाजी पूरी होने पर दूसरी बाजी सेट करने के लिए {{label:Home.NewGame}} पर क्लिक करें।

बाजी को PGN के रूप में कॉपी करने के लिए {{label:Board.Action.More}} मेनू में {{label:Board.Action.CopyPgn}} चुनें (`Ctrl/Cmd+K`)। बाजी से पहले या बाद में {{label:Board.Action.PasteGame}} (बोर्ड पर फ़ोकस होने पर `Ctrl/Cmd+V`) क्लिपबोर्ड का PGN या FEN नए विश्लेषण टैब में खोलता है। बाजी चलते समय यह उपलब्ध नहीं होता।
