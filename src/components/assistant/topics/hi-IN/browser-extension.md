---
id: browser-extension
title: ब्राउज़र एक्सटेंशन और बाजी के लिंक
summary: chessriddle-studio:// लिंक से Lichess और Chess.com की बाजियाँ सीधे Studio में खोलें।
source: 252539a8c43c64d1
---

ChessRiddle Studio ब्राउज़र एक्सटेंशन या आपके ऑपरेटिंग सिस्टम से भेजे गए `chessriddle-studio://` बाजी लिंक खोलता है।

जब Lichess या Chess.com की किसी बाजी का `chessriddle-studio://import?url=<game URL>` लिंक खोला जाता है:
- Studio बाजी का PGN Lichess या Chess.com से लाता है।
- बाजी एक नए विश्लेषण टैब में खुलती है और विंडो बोर्ड पर चली जाती है।
- जिस खाते की बाजियाँ आपने डाउनलोड की हैं, उस पर खेली गई पूरी हो चुकी बाजी आपकी डाउनलोड की गई बाजियों में सहेजी हुई बाजी के रूप में खुलती है, इसलिए विश्लेषण सहेजने पर वह वहीं अपडेट होती है। अगर बाजी वहाँ नहीं है, तो Studio पहले उसे जोड़ता है।
- बाजी लोड होते समय एक सूचना प्रगति दिखाती है, और बाजी न मिल पाने पर त्रुटि बताती है।

macOS और Windows पर इंस्टॉलर `chessriddle-studio://` URL स्कीम को अपने आप पंजीकृत करता है। Linux के AppImage संस्करण में Studio शुरू होते समय `chessriddle-studio://` के लिए डेस्कटॉप हैंडलर पंजीकृत करता है, ताकि ब्राउज़र लिंक ऐप को दे सके।

एक्सटेंशन के बिना भी आप Lichess या Chess.com की किसी बाजी का URL खुद इंपोर्ट कर सकते हैं: [[page:new-tab]] खोलें, {{label:Home.Card.ImportGame.Button}} पर क्लिक करें, {{label:Import.Online}} चुनें और {{label:Import.GameURL}} में लिंक पेस्ट करें।
