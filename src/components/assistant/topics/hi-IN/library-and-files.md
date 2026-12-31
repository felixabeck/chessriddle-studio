---
id: library-and-files
title: फ़ाइलें और लाइब्रेरी
summary: कार्य फ़ोल्डर तय करें, PGN फ़ाइलें बनाएँ और व्यवस्थित करें, बाजियाँ खोलें और सहेजें, और ट्रैश प्रबंधित करें।
source: ea0025a9a75510d5
---

[[page:library]] ({{label:SideBar.Library}}) आपके कार्य फ़ोल्डर की PGN फ़ाइलें (बाजियाँ, रेपर्टोयर, टूर्नामेंट, पहेलियाँ और दूसरी फ़ाइलें) और बाजियों के आपके डेटाबेस एक जगह लाती है।

फ़ाइलें बनाने से पहले कार्य फ़ोल्डर चुनें। अगर अब तक कोई फ़ोल्डर तय नहीं है, तो [[page:library]] पर {{label:Files.ChooseFolder}} पर क्लिक करें, या [[settings-category:directories]] में [[setting:files-directory]] ({{label:Settings.Directories.Files}}) सेट करें।

[[page:library]] पर:
- नई PGN फ़ाइल बनाने के लिए {{label:Files.CreateFile}} पर क्लिक करें, या फ़ाइलों को सब-फ़ोल्डर में रखने के लिए {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InFiles}} पर। फ़ोल्डर का नाम {{label:Library.Folders.Rename}} (उसकी पंक्ति में पेंसिल) से बदलें; उसकी फ़ाइलों की प्रशिक्षण प्रगति बनी रहती है। {{label:Library.Folders.OnlineGames}} का नाम नहीं बदलता और यह हमेशा सबसे अंत में रहता है।
- फ़ाइल के प्रकार या {{label:Library.GamesDatabase}} के अनुसार फ़िल्टर करने के लिए {{label:Common.Search}} बॉक्स और {{label:Files.FileType}} ड्रॉप-डाउन का उपयोग करें।
- किसी फ़ाइल को चुनकर उसकी बाजियों की झलक देखें (आँख वाले बटन से झलक अपनी चालें छिपा सकती है, [[setting:hide-preview-moves]]), उसे विश्लेषण बोर्ड पर खोलें, या {{label:Board.Action.More}} (⋯) -> {{label:Files.Rename}}, {{label:Files.Move}} और {{label:Common.Delete}} का उपयोग करें।
- फ़ाइल की झलक में {{label:Board.Action.More}} (⋯) -> {{label:Databases.Settings.ExportPGN}} फ़ाइल की हूबहू प्रति, जैसे सभी वेरिएशन वाला रेपर्टोयर, आपकी चुनी हुई जगह पर सहेजता है।
- Linux और macOS पर, आपके खातों से डाउनलोड की गई बाजियों और खोज अनुक्रमणिका वाली दूसरी PGN फ़ाइलों के लिए {{label:Collections.SearchGames}} वही बाजियाँ डेटाबेस के दृश्य में दिखाता है, फ़िल्टर और खिलाड़ी तथा ओपनिंग के आँकड़ों के साथ। सूची में ऐसी फ़ाइल पर डबल-क्लिक करने से वही दृश्य खुलता है। मूल PGN फ़ाइल ही रहती है: वहाँ किए गए बदलाव उसी में सहेजे जाते हैं।
- किसी PGN फ़ाइल या एक बाजी को डेटाबेस पर खींचकर उसकी प्रति बनाएँ। अपने फ़ाइल प्रबंधक से PGN फ़ाइलें इंपोर्ट करने के लिए डेटाबेस पर, या बोर्ड टैब के रूप में खोलने के लिए कहीं और छोड़ें।
- {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InDatabases}} आपके डेटाबेस के लिए फ़ोल्डर बनाता है। डेटाबेस और फ़ोल्डर उसमें खींचें, या {{label:Files.Move}} का उपयोग करें। ये आपके डेटाबेस फ़ोल्डर के भीतर असली फ़ोल्डर हैं। प्रतिद्वंद्वी की डाउनलोड की गई बाजियाँ {{label:Library.Folders.Opponents}} में जाती हैं। आपकी अपनी ऑनलाइन बाजियाँ {{label:Library.Folders.OnlineGames}} में जाती हैं: Windows पर आपके डेटाबेस फ़ोल्डर में, Linux और macOS पर आपकी फ़ाइलों के बीच PGN फ़ाइलों के रूप में। आप बाजियों को कहीं भी ले जा सकते हैं।

विश्लेषण बोर्ड पर फ़ाइल संपादित करते समय:
- बदलाव बोर्ड की ऊपरी पट्टी के सहेजने वाले बटन से (जो स्वतः सहेजना बंद, अनुपलब्ध या विफल होने पर दिखता है), ऐप के मेनू में {{label:Common.Save}} से, या {{label:Settings.Keybinds.Actions.SAVE_FILE}} शॉर्टकट से सहेजें।
- खोली हुई फ़ाइलों के बदलाव अपने आप सहेजने के लिए [[setting:auto-save]] ({{label:Settings.AutoSave}}) चालू करें।
- मौजूदा बाजी को लाइब्रेरी की किसी दूसरी फ़ाइल या डेटाबेस में सहेजने के लिए ऐप के मेनू में {{label:Board.Database.Save}} (या बोर्ड की ऊपरी पट्टी में {{label:Board.Action.More}} -> {{label:Board.Database.Save}}) का उपयोग करें।

फ़ाइल को {{label:Files.Trash}} में ले जाने से वह तुरंत हमेशा के लिए नहीं हटती। आप सूचना में तुरंत {{label:Common.Undo}} पर क्लिक कर सकते हैं, या [[page:library]] में {{label:Files.Trash}} भाग तक स्क्रॉल करके फ़ाइल के लिए {{label:Files.Restore}}, {{label:Files.DeletePermanently}} या {{label:Files.EmptyTrash}} चुन सकते हैं।

ChessRiddle खाता जुड़ा होने पर चुनी हुई PGN फ़ाइलों और बाजियों के डेटाबेस को ChessRiddle की अपनी निजी लाइब्रेरी में सिंक करने के लिए [[page:library]] पर {{label:Library.Sync.Action}} पर क्लिक करें (100 फ़ाइलों तक, हर फ़ाइल में 5 MB, 40,000 चालें और 5,000 बाजियाँ तक)। संपादन, नाम बदलना, चयन हटाना और फ़ाइल हटाना ChessRiddle पर आपकी फ़ाइलों को अपने आप अपडेट करते हैं; डाउनलोड की गई बाजियों का इतिहास स्थानीय रहता है। सिंक बंद करते समय आप ChessRiddle पर सिंक की गई फ़ाइलें रख या हटा सकते हैं। अपनी फ़ाइलें किसी दूसरे कंप्यूटर पर उपयोग करने के लिए वहाँ उसी खाते से साइन इन करें और सिंक चालू करें; आपके दूसरे डिवाइस की फ़ाइलें सिंक डायलॉग में दिखती हैं, और {{label:Library.Sync.Remote.Get}} उन्हें डाउनलोड करता है। उसके बाद एक डिवाइस पर किए गए संपादन दूसरों तक पहुँचते हैं, और Studio हर मिनट ChessRiddle को जाँचता है। नया नाम ChessRiddle पर दिखता है, लेकिन आपके दूसरे कंप्यूटरों पर नहीं। अगर आप एक कंप्यूटर पर किसी फ़ाइल का चयन हटाते हैं, उसे हटाते हैं या ChessRiddle से निकालते हैं, तो आपके दूसरे कंप्यूटर अपनी फ़ाइल रखते हैं और "{{label:Library.Sync.File.RemovedElsewhere}}" दिखाते हैं। वहाँ {{label:Library.Sync.File.UploadAgain}} उसे ChessRiddle पर वापस लाता है, और {{label:Files.MoveToTrash}} PGN फ़ाइल को उस कंप्यूटर से भी हटाता है। अगर कोई फ़ाइल दो डिवाइस पर बदली गई हो, या आपके डिवाइस और ChessRiddle पर एक ही नाम की फ़ाइलों की सामग्री अलग हो, तो Studio पूछता है कि कौन सा संस्करण रखना है: {{label:Library.Sync.Conflict.UseWebsite}}, {{label:Library.Sync.Conflict.KeepMine}} या {{label:Library.Sync.Conflict.KeepBoth}}। अगर आप कोई दूसरा डेटाबेस फ़ोल्डर चुनते हैं और सिंक किए गए डेटाबेस उसमें नहीं हैं, तो डेटाबेस का सिंक रुक जाता है और Studio पूछता है कि ChessRiddle पर उनकी प्रतियों का क्या करना है: {{label:Library.Sync.DatabaseFolder.Keep}} या {{label:Library.Sync.DatabaseFolder.Remove}}। वेबसाइट पर फ़ाइलें केवल पढ़ी जा सकती हैं।
