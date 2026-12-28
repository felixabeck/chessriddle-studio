---
id: online-accounts
title: ऑनलाइन खाते और प्रतिद्वंद्वी की तैयारी
summary: Lichess और Chess.com खाते जोड़ें, अपनी बाजियाँ डाउनलोड करें, और प्रतिद्वंद्वी की ओपनिंग का अध्ययन करने के लिए डेटाबेस के खिलाड़ियों से ऑनलाइन खाते जोड़ें।
source: c1c1f3821a5679bc
---

अपने Lichess और Chess.com खाते [[page:accounts]] ({{label:SideBar.Accounts}}) पर प्रबंधित करें।

खाता जोड़ने के लिए:
1. [[page:accounts]] पर {{label:Home.Accounts.Add}} पर क्लिक करें।
2. अगर आप कई खातों को एक खिलाड़ी प्रोफ़ाइल में रखना चाहते हैं, तो {{label:Home.Accounts.PlayerName}} डालें या चुनें।
3. {{label:Home.Accounts.Website}} में Lichess या Chess.com चुनें और {{label:Home.Accounts.Username}} डालें।
4. Lichess के लिए आप {{label:Home.Accounts.LoginWithBrowser}} पर सही का निशान लगाकर OAuth से साइन इन कर सकते हैं। साइन इन करने से बाजियाँ तेज़ी से डाउनलोड होती हैं और विश्लेषण बोर्ड पर Lichess के ऑनलाइन ओपनिंग एक्सप्लोरर मिलते हैं।
5. {{label:Common.Add}} पर क्लिक करें।

[[page:accounts]] पर हर खाता कार्ड में:
- अपनी रेटिंग और आँकड़े ताज़ा करने के लिए {{label:Home.Accounts.UpdateStats}} पर क्लिक करें।
- अपनी बाजियाँ स्थानीय डेटाबेस में डाउनलोड करने के लिए डाउनलोड बटन पर क्लिक करें (इसके बाद के डाउनलोड केवल पिछले डाउनलोड के बाद की नई बाजियाँ लाते हैं)।
- पहले डाउनलोड के बाद Studio आपकी नई बाजियाँ अपने आप लाता है: शुरू होने पर, जब आप उसकी विंडो पर लौटते हैं, और खुला रहने पर हर आधे घंटे में।
- Linux और macOS पर आपकी डाउनलोड की गई बाजियाँ एक PGN फ़ाइल में रहती हैं, जिसे पहला डाउनलोड [[page:library]] के {{label:Library.Folders.OnlineGames}} फ़ोल्डर में बनाता है।
- खाता हटाने के लिए {{label:Home.Accounts.RemoveAccount}} पर क्लिक करें।
- बाजियाँ डाउनलोड होने के बाद [[page:accounts]] का दायाँ भाग आपके निजी आँकड़े दिखाता है ({{label:Home.Personal.Overview}}, {{label:Home.Personal.Ratings}} और {{label:Home.Personal.Openings}})।

डेटाबेस से किसी प्रतिद्वंद्वी की ऑनलाइन ओपनिंग का अध्ययन करने के लिए:
1. [[page:library]] में कोई डेटाबेस खोलें और {{label:Databases.Card.Players}} टैब पर जाएँ।
2. किसी खिलाड़ी को चुनकर उसका खिलाड़ी कार्ड खोलें।
3. उस खिलाड़ी से एक या अधिक Lichess या Chess.com उपयोगकर्ता नाम जोड़ने के लिए खिलाड़ी के नाम के बगल में {{label:Databases.Opponent.AddShort}} पर क्लिक करें।
4. {{label:Databases.OpeningTree.Since}} और {{label:Databases.Opponent.TimeControls}} के अनुसार फ़िल्टर करने के लिए, या {{label:Databases.Opponent.RemoveGames}} या {{label:Databases.Opponent.Unlink}} चुनने के लिए {{label:Databases.Opponent.Manage}} पर क्लिक करें।
5. उसकी ऑनलाइन बाजियाँ लाने के लिए {{label:Databases.Opponent.Download}} (या {{label:Databases.Opponent.Update}}) पर क्लिक करें।
6. खिलाड़ी कार्ड के टैब ({{label:Home.Personal.Preparation}} या {{label:Home.Personal.Openings}}) में {{label:Databases.OpeningTree.Prepare}} पर क्लिक करें, ताकि एक विश्लेषण बोर्ड खुले जिसके एक्सप्लोरर में प्रतिद्वंद्वी की बाजियाँ पिन हों; आमने-सामने और ऑनलाइन बाजियों का उसका ओपनिंग ट्री देखने, रंग और {{label:Databases.OpeningTree.Since}} के अनुसार फ़िल्टर करने और कोई ख़ास लाइन चुनने के लिए पहले {{label:Home.Personal.Openings}} खोलें।
