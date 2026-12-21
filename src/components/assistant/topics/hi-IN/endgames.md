---
id: endgames
title: अंतिम खेल का प्रशिक्षण
summary: Studio के ख़िलाफ़ सैद्धांतिक अंतिम खेल खेलें; Studio हर चाल को अंतिम खेल की तालिकाओं से जाँचता है।
source: 5dccc0c9b8c936f4
---

अंतिम खेल का अभ्यास करने के लिए [[page:new-tab]] खोलें और {{label:Home.Card.Endgames.Title}} पर क्लिक करें। एक को छोड़कर सभी अंतिम खेलों की तालिकाएँ Studio के साथ आती हैं, इसलिए यह टैब ऑफ़लाइन चलता है; {{label:Endgames.Family.RookPawnRook}} की तालिकाएँ एक बार डाउनलोड करनी होती हैं।

दाईं ओर के पैनल में चुनें कि आप क्या अभ्यास करेंगे:
- {{label:Endgames.FamilyLabel}}: {{label:Endgames.Family.KingPawnKing}}, {{label:Endgames.Family.QueenPawn}}, {{label:Endgames.Family.RookPawn}}, {{label:Endgames.Family.BishopKnightMate}}, {{label:Endgames.Family.QueenRook}} या {{label:Endgames.Family.RookPawnRook}}।
- {{label:Endgames.RoleLabel}}: {{label:Endgames.Attacker}} के रूप में आपको जीती हुई स्थिति मिलती है और आपको उसे जीतना है; {{label:Endgames.Defender}} के रूप में आपको एक प्यादे या एक मोहरे की कमी वाली ड्रॉ स्थिति मिलती है और आपको ड्रॉ बचाना है। {{label:Endgames.Family.BishopKnightMate}} और {{label:Endgames.Family.QueenRook}} में रक्षक की भूमिका नहीं है।
- {{label:Endgames.LevelLabel}}: {{label:Endgames.Level.Easy}}, {{label:Endgames.Level.Medium}}, {{label:Endgames.Level.Hard}} या {{label:Endgames.Level.Any}}। कठिन स्थितियों में ऐसे मौके ज़्यादा होते हैं जहाँ केवल एक चाल परिणाम बचाती है, और ऐसी चालें भी ज़्यादा होती हैं जो उसे गँवा देती हैं। जिस प्यादे को बस दौड़कर पदोन्नत होना है, वह केवल सबसे आसान स्तर पर आता है।
- {{label:Endgames.ColourLabel}}: {{label:Endgames.White}}, {{label:Endgames.Black}} या {{label:Endgames.Random}}। इससे केवल यह तय होता है कि आप किस पक्ष से खेलते हैं।
- {{label:Training.ReplyLabel}}: {{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}} या {{label:Training.Reply.Slow}}। इससे तय होता है कि Studio आपकी चाल के बाद अपना जवाब खेलने से पहले कितनी देर रुकता है।

अगर आप अपनी पहली चाल से पहले या स्थिति समाप्त होने के बाद कोई विकल्प बदलते हैं, तो उससे मेल खाती स्थिति तुरंत शुरू हो जाती है। अगर आप उस स्थिति में चाल चल चुके हैं, तो Studio पहले पूछता है: {{label:Endgames.NewPosition}} मेल खाती स्थिति शुरू करता है, और {{label:Endgames.KeepPlaying}} बोर्ड की स्थिति बनाए रखता है। तब आपके नए विकल्प अगली स्थिति से लागू होते हैं।

जब आप पहली बार {{label:Endgames.Family.RookPawnRook}} चुनते हैं, तो {{label:Endgames.NewPosition}} की जगह उसकी तालिकाओं (33 MB) का एक कार्ड दिखता है। {{label:Common.Install}} पर क्लिक करें: डाउनलोड पूरा होने पर पहली स्थिति शुरू होती है और बाद के सत्र ऑफ़लाइन चलते हैं। इसके {{label:Endgames.TechniqueLabel}} विकल्प आक्रमणकारी के लिए {{label:Endgames.Technique.Lucena}} और रक्षक के लिए {{label:Endgames.Technique.Philidor}}, {{label:Endgames.Technique.Vancura}} और {{label:Endgames.Technique.ShortSide}} हैं।

{{label:Endgames.NewPosition}} पर क्लिक करें और बोर्ड पर अपनी चाल चलें। Studio सबसे मज़बूत बचाव या सबसे कठिन परीक्षा लेने वाले आक्रमण से जवाब देता है। आक्रमणकारी के रूप में Studio जीतने की कोशिश करता रहता है: जब तक हो सके, वह मोहरों की अदला-बदली और दोहराव से बचता है।

अगर कोई चाल परिणाम गँवा देती है, तो खेल तुरंत रुक जाता है और Studio कारण बताता है। फिर चुनें:
- {{label:Endgames.TakeBack}}: वह चाल हटाएँ और दूसरी आज़माएँ।
- {{label:Endgames.ShowMove}}: वह चाल हटाएँ और सही चाल को तीर के रूप में देखें। तब यह स्थिति हल नहीं हुई मानी जाती है।
- {{label:Endgames.NewPosition}}: इस स्थिति को छोड़ दें।

स्थिति तब हल होती है जब परिणाम पक्का हो जाए: आक्रमणकारी के लिए शहमात पर, या जब मोहरों का संतुलन बदले और जीत बनी रहे; रक्षक के लिए नियम से ड्रॉ होने पर, जब मोहरों का संतुलन बदले और ड्रॉ बना रहे, जब Studio के पास आपको परखने का कोई तरीका न बचे, या जब आप उसे 40 चालों तक बचा लें। अगली स्थिति के लिए {{label:Endgames.NextPosition}} पर, या चालों को विश्लेषण बोर्ड पर खोलने के लिए {{label:Endgames.Analyse}} पर क्लिक करें।

ऊपर की गिनती इस सत्र के परिणाम दिखाती है: {{label:Endgames.Results.FirstTry}}, {{label:Endgames.Results.WithTakeBacks}} और {{label:Endgames.Results.NotSolved}}।

AI कनेक्शन के साथ आपका निजी कोच पढ़ सकता है कि हर स्थिति कैसी रही: आपकी खेली गई चालें, वापस ली गई चालें और दिखाई गई चाल।
