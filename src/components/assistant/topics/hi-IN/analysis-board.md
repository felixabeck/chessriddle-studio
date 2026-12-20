---
id: analysis-board
title: विश्लेषण बोर्ड, वेरिएशन, टिप्पणियाँ और तीर
summary: बोर्ड पर चालें डालें, स्थितियाँ संपादित करें, वेरिएशन प्रबंधित करें, टिप्पणियाँ लिखें, चिह्न लगाएँ और तीर बनाएँ।
source: d511aef5ae676b62
---

विश्लेषण बोर्ड खोलने के लिए [[page:new-tab]] पर {{label:Home.Card.AnalysisBoard.Title}} पर क्लिक करें, या [[page:library]] से सहेजी हुई बाजी या रेपर्टोयर खोलें।

मोहरों को खींचकर या उन पर क्लिक करके चालें चलें (इसे [[setting:move-method]] में तय करें)। SAN नोटेशन में चालें लिखने के लिए आप [[setting:text-input]] ({{label:Settings.Inputs.TextInput}}) भी चालू कर सकते हैं। चालों में आगे-पीछे जाने के लिए नोटेशन के नीचे के बटन, तीर वाली कुंजियाँ या माउस का पहिया (अगर [[setting:scroll-moves]] चालू है) इस्तेमाल करें।

बोर्ड के ऊपर की पट्टी में ये क्रियाएँ हैं:
- {{label:Board.Action.PlayFromHere}}: मौजूदा स्थिति से बाजी शुरू करें।
- बोर्ड पलटें (`F`): बोर्ड के निचले भाग में सफ़ेद और काले को आपस में बदलें।
- सहेजें: तब दिखता है जब बाजी में बिना सहेजे बदलाव हों और स्वतः सहेजना बंद हो, उपलब्ध न हो (जैसे मसौदे के लिए) या विफल हुआ हो।
- {{label:Board.Action.More}}: मेनू खोलें, जिसमें {{label:Board.Action.NewAnalysis}} (उसी टैब में बोर्ड की जगह खाली बोर्ड; बिना सहेजे बदलाव हों तो पहले पूछा जाता है), {{label:Board.Database.Save}} (बाजी को लाइब्रेरी की फ़ाइल या डेटाबेस में सहेजें), {{label:Board.Action.TakeSnapshot}} (मौजूदा बोर्ड का चित्र सहेजें) और {{label:Board.Action.EditPosition}} (मोहरे रखकर या FEN संपादित करके अपनी स्थिति बनाएँ) हैं।
- पूर्ववत करने, फिर से करने, और बनाए हुए तीर या निशान मिटाने (जब [[setting:erase-drawables]] बंद हो) के लिए [[settings-category:keybinds]] के कीबोर्ड शॉर्टकट का उपयोग करें।

बाजी को PGN के रूप में कॉपी करने के लिए {{label:Board.Action.More}} में {{label:Board.Action.CopyPgn}} चुनें (`Ctrl/Cmd+K`)। डेटाबेस, लाइब्रेरी और प्रतिद्वंद्वी की बाजियों की झलक में भी राइट-क्लिक मेनू में {{label:Board.Action.CopyPgn}} है। क्लिपबोर्ड से बाजी या स्थिति खोलने के लिए {{label:Board.Action.PasteGame}} चुनें (बोर्ड पर फ़ोकस होने पर `Ctrl/Cmd+V`; लिखने के खानों में सामान्य पेस्ट ही होता है)। FEN वह स्थिति खोलता है, और PGN उसी टैब में मौजूदा बाजी की जगह वह बाजी खोलता है, जैसा {{label:Board.Action.NewAnalysis}} में होता है: बिना सहेजे बदलाव हों तो पहले पूछा जाता है, और इंजन तथा लेआउट बने रहते हैं। क्लिपबोर्ड में कई बाजियाँ हों तो पहली खुलती है; {{label:Home.Card.ImportGame.Button}} सभी को जोड़ता है।

किसी पहले की स्थिति से अलग चाल चलने पर वेरिएशन बनता है। नोटेशन में किसी भी चाल पर राइट-क्लिक करके {{label:Menu.PromoteVariation}}, {{label:Menu.PromoteToMainLine}}, {{label:Menu.CopyVariationPGN}}, {{label:Menu.DeleteMove}}, {{label:Menu.DeleteVariation}}, {{label:Menu.DeleteMovesAfter}}, {{label:Board.Action.PlayFromHere}}, {{label:Notation.AddDiagram}} या {{label:Notation.MarkGameEndHere}} चुनें। {{label:Notation.HideMoves}} के लिए नोटेशन के ऊपरी भाग का आँख वाला बटन, और {{label:Notation.TableView}}, {{label:Notation.ShowComments}}, {{label:Notation.ShowClockTimes}}, {{label:Notation.ShowEvaluations}}, {{label:Notation.ShowDiagrams}} और {{label:Notation.ShowVariations}} चालू या बंद करने के लिए {{label:Notation.ViewOptions}} मेनू का उपयोग करें। जब {{label:Notation.ShowClockTimes}} चालू हो, तो जिस चाल का घड़ी का समय दर्ज है, उसके बाद वह समय दिखता है। जब {{label:Notation.ShowEvaluations}} चालू हो, तो तालिका दृश्य में हर उस चाल के बाद इंजन का मूल्यांकन दिखता है जिसका मूल्यांकन मौजूद है।

बहुत से वेरिएशन वाली फ़ाइल में साइड लाइन के आगे का तीर उसे समेट देता है: उसकी पहली चालें और उसका आकार दिखते रहते हैं, इसलिए नोटेशन विषय-सूची की तरह पढ़ा जा सकता है। नोटेशन के ऊपरी भाग में {{label:Notation.CollapseLines}} और {{label:Notation.ExpandLines}} यह सबके लिए एक साथ करते हैं; समेटी हुई लाइन के भीतर की चाल पर जाने से वह खुल जाती है। मौजूदा चाल सुनहरे रंग से भरी होती है, सुनहरी रेखाएँ उसके आसपास की साइड लाइनें दिखाती हैं, और चालों के ऊपर की पंक्ति वहाँ तक का रास्ता दिखाती है: उस लाइन या मुख्य लाइन पर लौटने के लिए उसके किसी भाग पर क्लिक करें।

चालों पर चिह्न लगाने और टिप्पणियाँ लिखने के लिए {{label:Board.Tabs.Annotate}} टैब खोलें। `!!`, `!`, `!?`, `?!`, `?` या `??` लगाने या हटाने के लिए चाल की गुणवत्ता के चिह्न पर क्लिक करें (या 1 से 6 तक की कुंजियाँ दबाएँ), या मूल्यांकन और स्थिति के चिह्नों के लिए {{label:Annotate.ShowMore}} पर क्लिक करें। चिह्नों के नीचे के संपादक में आप फ़ॉर्मेट की हुई टिप्पणियाँ लिख सकते हैं और पाठ के बीच बोर्ड के आरेख चालू या बंद कर सकते हैं।

तीर बनाने और खाने उभारने के लिए बोर्ड पर राइट-क्लिक करके खींचें (या निशान लगाने के लिए किसी खाने पर राइट-क्लिक करें)। अलग रंगों के लिए ये कुंजियाँ दबाए रखें: {{label:Settings.Drawing.Red}} के लिए Shift, {{label:Settings.Drawing.Blue}} के लिए Alt, {{label:Settings.Drawing.Yellow}} के लिए Shift+Alt, {{label:Settings.Drawing.Orange}} के लिए Ctrl (macOS पर Cmd), और {{label:Settings.Drawing.Cyan}} के लिए Ctrl+Alt (macOS पर Cmd+Alt)। बोर्ड के ऊपर इनमें से कोई कुंजी दबाए रखने पर माउस पॉइंटर के बगल में एक छोटा बिंदु वह रंग दिखाता है जो राइट-क्लिक बनाएगा। पूरी सूची [[settings-category:keybinds]] में देखें।

{{label:Board.Tabs.Info}} टैब बाजी की जानकारी, FEN, PGN पाठ और ट्री के आँकड़े दिखाता है, और कई बाजियों वाली PGN फ़ाइल में बाजियों के बीच बदलने देता है।

विश्लेषण बोर्ड को अपने हिसाब से लगाने के लिए किसी पैनल का टैब ({{label:Board.Tabs.Analysis}}, {{label:Board.Analysis.Report}}, {{label:Board.Tabs.Database}}, {{label:Board.Tabs.Annotate}}, {{label:Board.Tabs.Coach}} या {{label:Board.Tabs.Info}}) या इंजन के कार्ड का छह बिंदुओं वाला हैंडल खींचें, या टैब पट्टी, नोटेशन के ऊपरी भाग या पैनल के ऊपरी भाग के हैंडल बटन का उपयोग करें। इससे आप किसी भाग को दूसरे के बगल में, ऊपर या नीचे रख सकते हैं, पूर्वावलोकन के साथ या कीबोर्ड से। किसी पैनल को दो भागों के ऊपर फैलाने के लिए (जैसे नोटेशन और टैब दोनों के ऊपर {{label:Board.Tabs.Database}}) पहले पैनल को उनमें से एक के ऊपर रखें और फिर दूसरे को उसके बगल में ले जाएँ। वापस भेजने के लिए {{label:Board.Area.ReturnToTabs}} (या इंजन की विंडो के लिए {{label:Board.Area.ReturnToEngines}}) का उपयोग करें या उस भाग को टैब की सूची पर वापस खींचें।

रेपर्टोयर, बाजी और प्रतिद्वंद्वी की तैयारी वाले टैब अपना-अपना लेआउट रखते हैं। तीन तैयार लेआउट साथ आते हैं ({{label:Board.Layout.Preset.Repertoire}}, {{label:Board.Layout.Preset.GameReview}} और {{label:Board.Layout.Preset.Preparation}}), और आप {{label:Board.Action.More}} ({{label:Board.Layout.SaveAs}} और {{label:Board.Layout.Manage}}) या {{label:Menu.View}} ({{label:Board.Layout.SaveAs}} और {{label:Board.Layout.LayoutsMenu}}) से अपने लेआउट सहेज सकते हैं, उनके बीच बदल सकते हैं, और सहेजे हुए लेआउट का नाम बदल सकते हैं या उन्हें हटा सकते हैं। तीनों तरह के टैब के लिए तैयार लेआउट लौटाने के लिए [[setting:board-layout]] ({{label:Settings.BoardLayout.Reset}}) का उपयोग करें; आपके सहेजे हुए लेआउट बने रहते हैं।

भागों का आकार बदलने के लिए उनके बीच की रेखा खींचें। केवल रेखा के दोनों ओर के भाग बदलते हैं; जिस भाग की केवल शीर्षक पट्टी बची हो, वह धक्का अगले भाग को दे देता है।

टैब छिपाने के लिए, जैसे जब आपके काम के सभी पैनल अलग भागों के रूप में दिख रहे हों, टैब पट्टी के अंत में हैंडल के नीचे {{label:Board.Area.HideTabs}} पर क्लिक करें; पड़ोसी भाग उनकी जगह ले लेते हैं। टैब अपनी जगह और आकार बनाए रखते हैं: उन्हें {{label:Board.Arrange.ShowTabs}} बटन से, जो उनके छिपे रहने तक नोटेशन के ऊपरी भाग में दिखता है, टैब के किसी शॉर्टकट से, या रिपोर्ट बनाकर फिर दिखाएँ। टैब छिपे होने पर आप जो पैनल लौटाते हैं, वह छिपे हुए टैब में चला जाता है। उस दौरान {{label:Board.Arrange.ShowTabs}} {{label:Board.Action.More}} और {{label:Menu.View}} में भी होता है।
