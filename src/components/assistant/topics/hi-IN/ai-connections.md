---
id: ai-connections
title: कोच और AI कनेक्शन
summary: कोच को चालू करने के लिए कोई AI प्रदाता या स्थानीय मॉडल जोड़ें।
source: 20317703c58b4ebd
---

कोच हर पेज पर और बोर्ड पर AI कनेक्शन से चलता है। उससे अपनी शतरंज के बारे में या Studio कैसे काम करता है, यह पूछें। अपने कनेक्शन [[settings-category:coach]] ({{label:Settings.AI}}) में प्रबंधित करें।

कनेक्शन [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) में किसी पाठ की स्थिति चित्र से भी पढ़ सकता है: केवल चित्र भेजा जाता है, और उससे पहले हर कनेक्शन के लिए एक बार सूचना दिखाकर पूछा जाता है।

कनेक्शन जोड़ने के लिए [[settings-category:coach]] में इनमें से एक विकल्प चुनें:
- {{label:Settings.Coach.SignIn.ChatGpt}}: ब्राउज़र में अपने ChatGPT खाते से साइन इन करें। इसके लिए ChatGPT Plus या Pro प्लान चाहिए: ChatGPT दूसरे ऐप को मुफ़्त खाते का उपयोग नहीं करने देता।
- {{label:Settings.Coach.SignIn.Grok}}: डिवाइस कोड से Grok में साइन इन करें (अनौपचारिक)।
- {{label:Settings.Coach.Connections.Add}}: OpenAI के अनुकूल आधार पता और, चाहें तो, API कुंजी डालें। OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama और LM Studio के लिए पहले से तय विकल्प मिलते हैं। कोच हर सवाल के साथ 20,000 से ज़्यादा टोकन भेजता है। इसलिए Ollama या LM Studio के लोकल मॉडल को कम से कम 64,000 टोकन की कॉन्टेक्स्ट लंबाई चाहिए, जो उसी प्रोग्राम में सेट होती है। कम होने पर सवाल विफल होते हैं या मॉडल उनका एक हिस्सा नहीं देखता।

कुंजियाँ और साइन-इन की जानकारी आपके कंप्यूटर के सिस्टम कीरिंग में सहेजी जाती है। कम से कम एक कनेक्शन सहेजने के बाद कोच {{label:Menu.Help}} मेनू ({{label:Navigation.AskCoach}}) और नेविगेशन पंक्ति ({{label:Navigation.AskCoach}}) में दिखता है।

कनेक्शन, मॉडल और सोच का स्तर [[setting:coach-model]] ({{label:Settings.Coach.Model}}) में चुनें। कोच इसी चयन से जवाब देता है। {{label:Coach.Send}} के बगल का मॉडल बटन दिखाता है कि कौन सा मॉडल जवाब देता है और वही चयन बदलता है; उसके बगल में {{label:Coach.NewConversation}} है।

किसी कनेक्शन को जाँचने और उसके उपलब्ध मॉडल देखने के लिए {{label:Settings.Coach.Connection.Check}} का, या उसे हटाने के लिए {{label:Settings.Coach.Connection.Remove}} का उपयोग करें।

विश्लेषण बोर्ड पर कोच का उपयोग करने के लिए:
- {{label:Board.Tabs.Coach}} टैब खोलें (या {{label:Settings.Keybinds.Actions.COACH_TAB}} शॉर्टकट दबाएँ)।
- अपनी विश्लेषण लाइनें जाँचने के लिए कोच को स्थानीय शतरंज इंजन चाहिए। वह कौन सा इंजन ले, यह [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}) में चुनें, या [[page:engines]] ({{label:SideBar.Engines}}) पर कोई इंजन इंस्टॉल करें।
- बोर्ड की स्थिति, पूरी बाजी या अपने प्रशिक्षण के बारे में पूछें। कोच स्थिति को इंजन से तभी जाँचता है जब आपके सवाल के लिए ज़रूरी हो।
- कोच के जवाबों की लाइनों पर पॉइंटर ले जाकर या क्लिक करके आप उन्हें छोटे बोर्ड पर देख सकते हैं; बाजी नहीं बदलती। लाइन को वेरिएशन के रूप में डालने के लिए उसके बगल में {{label:Coach.InsertLine}} पर क्लिक करें।

कोच क्या जानता है और क्या करता है:
- कोच आपकी प्रशिक्षण योजना और सामग्री, आपकी नोटबुक, प्रशिक्षण के रिकॉर्ड और पुनरावलोकन, और आपकी समीक्षा की हुई बाजियाँ जानता है, और उनके बारे में आपसे बात करता है। आपकी रेटिंग वह हर साइट और समय नियंत्रण की सबसे नई समीक्षित रेटेड बाजी से लेता है, उस बाजी की तारीख के साथ। प्रशिक्षण सामग्री कहाँ रखी है, यह वह नहीं जानता, और उसे खुद नहीं खोल सकता। सामग्री से लगी फ़ाइल में वह खोज सकता है और ज़रूरी हिस्से पढ़ सकता है।
- किसी AI कनेक्शन से आपका पहला सवाल कोच की सूचना खोलता है; सवाल भेजने के लिए {{label:PersonalCoach.Notice.Accept}} पर क्लिक करें (उससे पहले कुछ नहीं भेजा जाता)। कनेक्शन के प्रदाता को क्या भेजा जाता है, इसकी सूची सूचना में और इस पेज के अंत में है। आप सूचना पहले भी खोल सकते हैं: [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}) के परिचय कार्ड पर {{label:PersonalCoach.ShowNotice}} से, या जब कोई इंपोर्ट डायलॉग या शुरू की गई क्रिया उसे ऐसे कनेक्शन के लिए दिखाए जिसने उसे स्वीकार नहीं किया है। किसी कनेक्शन के लिए कोच को बंद करने के लिए [[settings-category:coach]] ({{label:Settings.AI}}) में वह कनेक्शन हटाएँ। जब सूचना का नया पाठ यह बदलता है कि क्या भेजा जाता है, तो कोच आपके अगले सवाल से पहले एक बार फिर पूछता है; परिचय कार्ड और कोच पैनल यह बताते हैं।
- विश्लेषण के अलावा किसी भी पेज के बगल में साइड पैनल को कोच के साथ खोलने के लिए ऊपर {{label:Navigation.AskCoach}} पर क्लिक करें, या [[page:coach]] ({{label:SideBar.Coach}}) खोलें। विश्लेषण बोर्ड पर {{label:Navigation.AskCoach}} बोर्ड का {{label:Board.Tabs.Coach}} पैनल खोलता है। वहाँ भी वही कोच और वही बातचीत है: वह बाजी देखता है, लाइनें इंजन से जाँचता है (इंजन ज़रूरी है), और आप उसकी लाइनें वेरिएशन के रूप में डाल सकते हैं। जब कोच बाजी की किसी चाल का नाम ले, तो बोर्ड को उस चाल पर लाने के लिए उस पर क्लिक करें। साइड पैनल के शीर्ष पर {{label:Board.SecondWindow.Move}} से कोच दूसरी विंडो में चला जाता है और बोर्ड व पेज बदलने पर भी वहीं रहता है। आप किसी भी सवाल या जवाब को चुनकर कॉपी कर सकते हैं। बातचीत विंडो की होती है, बाजी की नहीं; Studio उसे इस कंप्यूटर पर रखता है और दोबारा शुरू करने पर फिर खोलता है। {{label:Coach.NewConversation}} के बगल में {{label:Coach.Conversations}} आपकी पिछली बातचीत को दिनों के अनुसार दिखाता है, जिन्हें आप खोल, हटा या नया नाम दे सकते हैं; ज़्यादा होने पर खोज भी मिलती है। खोली गई पिछली बातचीत अभी खुली हुई बाजी पढ़ती है।
- जब आप पहली बार साइड पैनल खोलते हैं और कोच के पास अब तक आपके बारे में कोई नोट नहीं है, तो एक कार्ड कोच को आपसे परिचित होने देने का विकल्प देता है: {{label:PersonalCoach.Setup.Start}} आपके लक्ष्य, समय और अभ्यास के तरीके पर कुछ छोटे सवाल शुरू करता है, जिनमें से कोई भी छोड़ा जा सकता है, और फिर कोच प्रशिक्षण योजना सुझा सकता है। {{label:PersonalCoach.Setup.NotNow}} कार्ड हटा देता है, और {{label:PersonalCoach.Setup.Button}} से सवाल बाद में शुरू होते हैं।
- [[page:coach]] → {{label:Coach.Section.MyGames}} में {{label:Coach.Insights.AskCoach}} कोच से पूछता है कि उस भाग में दिख रही बाजियों में क्या दोहराया जाता है, उसकी अवधि और फ़िल्टर के साथ; तब कोच हर बाजी की एक पंक्ति पढ़ता है, 100 तक। [[page:coach-training]] में सबसे नए साप्ताहिक और सबसे नए मासिक पुनरावलोकन पर {{label:Coach.Training.Review.Discuss}} से आप उस पर बात कर सकते हैं। दोनों तभी दिखते हैं जब AI कनेक्शन हो।
- कोच से अपनी खेली हुई बाजियों के बारे में पूछें, जैसे पिछली बाजियाँ, किसी के ख़िलाफ़, या किसी ओपनिंग या समय की बाजी: वह उन्हें आपकी समीक्षित बाजियों में खोजता है और ज़रूरी बाजियाँ आपकी टिप्पणियों, समीक्षा और नोट के साथ पढ़ता है। काम करते समय वह दिखाता है कि वह कब खोज रहा है और कौन सी बाजी पढ़ रहा है। केवल समीक्षा की हुई बाजियाँ मिलती हैं: न बहुत छोटी, न बहुत लंबी और समीक्षा की अवधि के भीतर। जब कोच जवाब में आपकी किसी बाजी का नाम लेता है, तो उसके बगल का बटन वह बाजी उसकी समीक्षा के साथ खोलता है।
- जब आपकी किसी बाजी की अब तक समीक्षा नहीं हुई हो, तो कोच बता सकता है कि क्यों, और आप उससे उसकी समीक्षा करवाने को कह सकते हैं: एक बार में 20 बाजियों तक, 12 महीने से पुरानी बाजियाँ भी, और तब भी जब अपने आप समीक्षा बंद हो। आपका इंजन इसी कंप्यूटर पर पृष्ठभूमि में उनकी समीक्षा बाकी बाजियों से पहले करता है। परिणाम के लिए बाद में कोच से फिर पूछें। यह केवल आपकी खुद की खेली हुई बाजियों के लिए है।
- कोच आपके बारे में अपनी याद [[page:coach]] → {{label:Coach.Section.Profile}} ({{label:Coach.Profile.Title}}) में रखता है: आपकी प्रोफ़ाइल और {{label:Coach.Profile.CoachNotesTitle}}, जिन्हें वह खुद ताज़ा रखता है और हर सवाल के साथ पढ़ता है। आपकी शतरंज की पृष्ठभूमि भी वहीं है; ज़रूरी होने पर कोच उसे पढ़ता है। आपके कहने पर या उस पर बात होने के बाद कोच आपकी अपनी नोटबुक प्रविष्टियाँ भी बदलता है, जिन पर "{{label:Coach.Notebook.Badge.ChangedByCoach}}" लिखा होता है, और आपके भेजे हुए पाठ से प्रशिक्षण सामग्री बनाता है। बदलाव वापस लेने के लिए जवाब के नीचे या {{label:Coach.Profile.CoachNotesTitle}} के नीचे {{label:Coach.Notebook.Changes.Action.Undo}} पर क्लिक करें। जब तक [[page:coach]] → {{label:Coach.Section.MyGames}} में {{label:Coach.WriteAccess.Title}} के अंतर्गत {{label:Coach.WriteAccess.GameNotes}} चालू है, वह बाजियों के नोट भी खुद लिखता है: आपके लिखे नोट में वह जोड़ता है और आपका अपना पाठ आपकी सहमति के बाद ही बदलता है। जब एक जवाब से कई बदलाव हुए हों, तो {{label:Coach.Notebook.Changes.Action.UndoAll}} उन्हें एक साथ वापस लेता है।
- जो आप हाथ से कर सकते हैं, कोच आपके कहने भर से करता है: फ़ोकस में सिद्धांत, संग्रहीत प्रविष्टियाँ, गलतियों के प्रकार, नोटबुक प्रविष्टियाँ हटाना, कोई बाजी, पेज या ट्रेनर खोलना, अभ्यास सत्र शुरू करना, और Studio की वे सेटिंग्स बदलना जिनके नाम इस पेज के अंत की सूची में हैं। वह इसके अलावा क्या लिखता है, इसे {{label:Coach.WriteAccess.Title}} के तीन स्विच सीमित करते हैं; शुरू में तीनों चालू होते हैं। जब तक {{label:Coach.WriteAccess.GameComments}} चालू है, कोच आपके कहने पर आपकी सहेजी गई बाजियों और रेपर्टोयर में टिप्पणियाँ, वेरिएशन और चाल के चिह्न लिखता है, आपकी बाजियों का विवरण बदलता है, और बाजियाँ, लाइनें, अध्याय और रेपर्टोयर फ़ाइलें जोड़ता है। बाजियों के नोट वह तभी हटाता है जब {{label:Coach.WriteAccess.GameNotes}} चालू हो, और प्रशिक्षण सामग्री तभी बदलता या हटाता है जब {{label:Coach.WriteAccess.Training}} चालू हो। आप उसके बदलाव पूर्ववत कर सकते हैं, सिवाय नई रेपर्टोयर फ़ाइल, सेटिंग्स और इसके कि कौन-सी बाजियाँ आपकी गिनी जाती हैं, जिन्हें आप खुद वापस बदलते हैं। वह कभी फ़ाइलें या डेटाबेस नहीं हटाता, खेली गई चालें या अपने कनेक्शन और स्विच नहीं बदलता और पैसे खर्च नहीं करता। आपके AI कनेक्शन के प्रदाता को जो जाता है, उसके अलावा वह केवल एक स्थिति में Studio से बाहर डेटा भेजता है: जब आप उससे अपना रेपर्टोयर जाँचने को कहते हैं, तो Studio उसकी स्थितियाँ ChessDB को भेजता है, और आपके एक सूचना स्वीकार करने से पहले कुछ नहीं भेजा जाता। वह रेपर्टोयर अभ्यास, ChessRiddle प्रशिक्षण, ऑफ़लाइन पहेलियों, एंडगेम ट्रेनर और कोऑर्डिनेट ट्रेनर से आपके अभ्यास सत्र पढ़ता है। अगर आप बताएँ कि किसी दूसरे नाम या डेटाबेस की बाज़ियाँ आपकी हैं, तो वह [[page:coach]] में {{label:Coach.YourGames.Title}} के अंतर्गत नाम जोड़ता है या स्रोत चालू करता है; उसे आप वहीं वापस बदलते हैं। उससे पूछें कि आपकी ChessBase ओपनिंग बुक किसी स्थिति में क्या बताती हैं: वह केवल ओपनिंग एक्सप्लोरर में आपकी जोड़ी हुई बुक पढ़ता है ({{label:Board.Database.OpeningBooks}})।
- जब तक {{label:Coach.WriteAccess.Title}} में {{label:Coach.WriteAccess.Training}} चालू है, जैसा शुरू में होता है, कोच प्रशिक्षण योजनाएँ खुद सहेजता है। बंद होने पर वह उन्हें केवल सुझाता है; आप उन्हें [[page:coach-training]] ({{label:Coach.Section.Training}}) में {{label:PersonalCoach.Proposal.Review}} से खोलते हैं और खुद सहेजते हैं।
- किसी उत्तर को सुनने के लिए उसके नीचे स्पीकर ({{label:CoachVoice.Read}}) पर क्लिक करें। पहली बार Studio वाणी प्रोग्राम और उत्तर की भाषा की आवाज़ डाउनलोड करने का विकल्प देता है; अभी हर भाषा की आवाज़ नहीं है। [[setting:coach-read-aloud]] ({{label:Settings.Coach.ReadAloud}}) तय करता है कि उत्तर कब अपने आप पढ़े जाएँ, और [[setting:coach-voice-speed]] ({{label:Settings.Coach.VoiceSpeed}}) कि कितनी तेज़ी से। आवाज़ इसी कंप्यूटर पर चलती है।
- अपना प्रश्न बोलने के लिए प्रश्न के खाने के पास माइक्रोफ़ोन ({{label:CoachVoice.Input.Start}}) पर क्लिक करें, और रोकने के लिए फिर से क्लिक करें या Enter दबाएँ। एक रिकॉर्डिंग अधिकतम 2 मिनट की होती है। Studio आपकी बात इसी कंप्यूटर पर लिखकर खाने में रखता है, जहाँ आप उसे बदल सकते हैं; वह आपके भेजने पर ही जाती है। रिकॉर्डिंग रखी नहीं जाती।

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
