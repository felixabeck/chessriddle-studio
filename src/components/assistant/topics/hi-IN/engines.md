---
id: engines
title: शतरंज इंजन और विश्लेषण पैनल
summary: स्थानीय और क्लाउड इंजन इंस्टॉल करें या जोड़ें, UCI विकल्प सेट करें, और बोर्ड पर लाइव विश्लेषण का उपयोग करें।
source: 7edcdf42ce9e6e78
---

अपने शतरंज इंजन [[page:engines]] ({{label:SideBar.Engines}}) पर प्रबंधित करें।

इंजन जोड़ने के लिए [[page:engines]] पर {{label:Common.AddNew}} पर क्लिक करके {{label:Engines.Add.Title}} खोलें:
- {{label:Common.Download}}: कैटलॉग से पहले से तैयार इंजन (जैसे Stockfish) {{label:Common.Install}} से इंस्टॉल करें। Maia आपकी चुनी हुई रेटिंग वाले इंसान की तरह खेलता है। Windows पर मिलने वाले Leela Chess Zero के लिए NVIDIA ग्राफ़िक्स कार्ड चाहिए।
- {{label:Engines.Add.Cloud}}: ऑनलाइन विश्लेषण इंजन (ChessDB या Lichess Cloud) {{label:Common.Add}} से जोड़ें।
- {{label:Engines.Add.FromFile}}: आपके कंप्यूटर पर पहले से मौजूद UCI इंजन की प्रोग्राम फ़ाइल पंजीकृत करें।

किसी भी इंजन को सेट करने के लिए उसे [[page:engines]] पर चुनें। स्थानीय इंजन के लिए आप सामान्य जानकारी संपादित कर सकते हैं, डिफ़ॉल्ट UCI विकल्प (जैसे Threads, Hash और MultiPV) तय कर सकते हैं, Syzygy टेबलबेस जैसी संसाधन फ़ाइलें लगा सकते हैं, डिफ़ॉल्ट मान लौटाने के लिए {{label:Engines.Settings.Reset}}, कॉन्फ़िगरेशन की प्रति बनाने के लिए {{label:Common.Duplicate}} या उसे हटाने के लिए {{label:Common.Remove}} पर क्लिक कर सकते हैं। क्लाउड इंजन के लिए आप नाम और {{label:Engines.Settings.NumOfLines}} संपादित कर सकते हैं। हर इंजन के कार्ड और बोर्ड पर उसके तीरों का {{label:Settings.Drawing.Color}} आप चुन सकते हैं, और उसके चित्र पर क्लिक करके दूसरा चित्र चुन सकते हैं।

इंजन का नया संस्करण इस्तेमाल करने के लिए, या जब उसकी प्रोग्राम फ़ाइल कहीं और ले जाई गई हो या बदल दी गई हो, {{label:Engines.Upgrade.Title}} पर क्लिक करें: कैटलॉग से संस्करण चुनें या {{label:Engines.Program.ChooseFile}} पर क्लिक करें। इंजन वे सभी सेटिंग रखता है जो नया प्रोग्राम सपोर्ट करता है, साथ ही अपना रंग और चित्र भी।

विश्लेषण बोर्ड पर {{label:Board.Tabs.Analysis}} टैब खोलें:
- पैनल में कौन से इंस्टॉल किए हुए इंजन लोड हों, यह चुनने के लिए {{label:Board.Analysis.SelectEngines}} पर, या [[page:engines]] पर जाने के लिए {{label:Board.Analysis.ManageEngines}} पर क्लिक करें।
- विश्लेषण शुरू करने या रोकने के लिए इंजन के कार्ड पर {{label:Board.Analysis.EnableEngine}} या {{label:Board.Analysis.DisableEngine}} पर क्लिक करें, या नीचे की पंक्ति में {{label:Board.Analysis.EnableAllEngines}} का उपयोग करें।
- पहली बार खोलने पर बोर्ड [[setting:engine-start]] के अनुसार इंजन अपने-आप शुरू करता है: डिफ़ॉल्ट रूप से वे इंजन जिन्हें आपने पिछली बार हाथ से शुरू किया था।
- प्रतिद्वंद्वी के ख़तरे का विश्लेषण करने के लिए {{label:Board.Analysis.CheckThreat}} पर क्लिक करें (या {{label:Settings.Keybinds.Actions.TOGGLE_THREAT_MODE}} शॉर्टकट दबाएँ)।
- कार्ड पर लाइनों के चयन से 1 से 5 लाइनें चुनें, या खोज की सीमा और UCI विकल्प जैसी टैब की अपनी सेटिंग्स बदलने के लिए {{label:Board.Analysis.EngineSettings}} पर क्लिक करें।
- इंजन के कार्ड को उसके छह बिंदुओं वाले हैंडल ({{label:Board.Analysis.ReorderEngine}}) से खींचकर उसका क्रम बदलें या उसे अलग विंडो के रूप में बोर्ड पर निकाल लें; कीबोर्ड से हिलाने के लिए हैंडल पर क्लिक करें। उसे वापस लाने के लिए {{label:Board.Area.ReturnToEngines}} पर क्लिक करें या विंडो को टैब की सूची (या {{label:Board.Tabs.Analysis}} के शीर्षक) पर वापस खींचें। उसी जगह पर अपना कोई दूसरा इंजन रखने के लिए विंडो में इंजन के नाम पर क्लिक करें। किसी इंजन को दूसरी स्क्रीन पर दिखाने के लिए उसकी ग्रिप के मेनू में या उसकी विंडो के शीर्षक में {{label:Board.SecondWindow.Move}} चुनें (बटन देखने के लिए संकीर्ण विंडो को चौड़ा करें); विषय “विश्लेषण बोर्ड, वेरिएशन, टिप्पणियाँ और तीर” दूसरी विंडो के बारे में बताता है।
- अगर कोई इंजन विफल हो जाए, तो उसका UCI संवाद देखने के लिए {{label:Board.Analysis.RetryEngine}} के बगल में {{label:Board.Analysis.Logs}} पर क्लिक करें। चलते हुए इंजन के लिए यही बटन उसके कार्ड पर {{label:Board.Analysis.EngineSettings}} में है।

बोर्ड पर इंजन के तीर [[setting:arrows]] ({{label:Settings.Arrows}}) से नियंत्रित करें। स्थानीय इंजन [[setting:engines-directory]] में तय फ़ोल्डर में रखे जाते हैं।
