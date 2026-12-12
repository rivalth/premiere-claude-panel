/*
 * Minimal UI translations. The panel follows Premiere's UI language when it
 * is Turkish and falls back to English otherwise. Claude itself always replies
 * in the language the user writes in.
 *
 * Exposes globalThis.PCP_I18N = { t, apply, lang }.
 */
(function (root) {
  "use strict";

  const STRINGS = {
    en: {
      "status.idle": "Ready",
      "status.working": "Working...",
      "status.connecting": "Connecting to helper...",
      "status.connected": "Helper connected",
      "status.disconnected": "Helper disconnected",
      "status.error": "Error",
      "status.looksFine": "✓ Edit looks fine",
      "btn.new": "New chat",
      "btn.suggest": "Suggestions",
      "btn.findToken": "Find automatically",
      "settings.tokenFound": "Token found. Press Save.",
      "settings.tokenNotFound": "No helper settings found. Is the helper installed?",
      "msg.suggestOn": "Suggestion mode is on. When you edit the timeline yourself, Claude checks the change and only speaks up if it sees a concrete problem. It never edits in this mode.",
      "msg.suggestOff": "Suggestion mode is off.",
      "btn.settings": "Settings",
      "btn.save": "Save",
      "btn.send": "Send",
      "btn.stop": "Stop",
      "btn.confirm": "Yes, do it",
      "btn.cancel": "Cancel",
      "settings.mode": "Connection mode",
      "settings.mode.api": "API key",
      "settings.mode.sub": "Subscription (local helper, personal use)",
      "settings.apiKey": "Claude API key",
      "settings.apiKey.hint": "Stored in UXP secure storage on this computer.",
      "settings.port": "Helper port",
      "settings.token": "Pairing token",
      "settings.sub.hint": "Runs on your own Claude subscription through the local helper. Personal use only.",
      "settings.model": "Model",
      "settings.effort": "Effort",
      "settings.saved": "Saved.",
      "effort.low": "Low (fast)",
      "effort.medium": "Medium",
      "effort.high": "High (thorough)",
      "input.placeholder": "e.g. Add a red marker every 30 seconds",
      "input.hint": "Ctrl/Cmd+Enter to send",
      "cap.razor.on": "Razor cutting is available in this Premiere version.",
      "cap.razor.off": "Razor cutting needs Premiere 27.1+. Until then Claude marks cut points with markers.",
      "settings.templates": "Title template for this project",
      "settings.templates.name": "Name for a new template",
      "btn.addTemplate": "Add template...",
      "btn.removeTemplate": "Remove",
      "templates.none": "No template: titles are images",
      "templates.default": "Default template",
      "templates.needHelper": "Title templates need the helper program.",
      "templates.hint": "Claude uses this template for titles in this project; the text stays editable in Premiere.",
      "templates.saved": "Saved for this project.",
      "templates.added": "Template added and selected for this project. Text fields: ",
      "templates.removed": "Template removed.",
      "templates.noProject": "Open a project first.",
      "cap.media.on": "Helper connected: silence/shot detection, contact sheets and titles are on.",
      "cap.media.off": "Silence/shot detection, contact sheets and titles need the helper (with ffmpeg).",
      "cap.whisper.on": "Whisper transcription is ready.",
      "cap.whisper.off": "Whisper is not set up; Premiere's own transcript is used.",
      "settings.helper.optional": "Optional in API key mode: the helper adds silence and shot detection, Whisper and titles.",
      "msg.needKey": "Add your Claude API key in Settings first.",
      "msg.needToken": "Start the helper and paste its pairing token in Settings.",
      "msg.confirm": "Claude wants to run {tool}. Continue?",
      "msg.declined": "You cancelled this edit.",
      "msg.welcome": "Tell me what to do in your sequence: add markers, import media, insert or remove clips. Every edit is one undo step (Ctrl/Cmd+Z).",
      "msg.newChat": "Started a new chat.",
    },
    tr: {
      "status.idle": "Hazır",
      "status.working": "Çalışıyor...",
      "status.connecting": "Yardımcı programa bağlanıyor...",
      "status.connected": "Yardımcı program bağlı",
      "status.disconnected": "Yardımcı program bağlı değil",
      "status.error": "Hata",
      "status.looksFine": "✓ Edit iyi görünüyor",
      "btn.new": "Yeni sohbet",
      "btn.suggest": "Öneriler",
      "btn.findToken": "Otomatik bul",
      "settings.tokenFound": "Token bulundu. Kaydet'e bas.",
      "settings.tokenNotFound": "Yardımcı program ayarı bulunamadı. Kurulu mu?",
      "msg.suggestOn": "Öneri modu açık. Timeline'da kendin bir değişiklik yaptığında Claude değişikliği kontrol eder ve yalnızca somut bir sorun görürse konuşur. Bu modda hiçbir düzenleme yapmaz.",
      "msg.suggestOff": "Öneri modu kapalı.",
      "btn.settings": "Ayarlar",
      "btn.save": "Kaydet",
      "btn.send": "Gönder",
      "btn.stop": "Durdur",
      "btn.confirm": "Evet, yap",
      "btn.cancel": "Vazgeç",
      "settings.mode": "Bağlantı modu",
      "settings.mode.api": "API anahtarı",
      "settings.mode.sub": "Abonelik (yerel yardımcı, kişisel kullanım)",
      "settings.apiKey": "Claude API anahtarı",
      "settings.apiKey.hint": "Bu bilgisayarda UXP güvenli depolamasında saklanır.",
      "settings.port": "Yardımcı program portu",
      "settings.token": "Eşleştirme anahtarı (token)",
      "settings.sub.hint": "Yerel yardımcı program üzerinden kendi Claude aboneliğinle çalışır. Yalnızca kişisel kullanım içindir.",
      "settings.model": "Model",
      "settings.effort": "Efor",
      "settings.saved": "Kaydedildi.",
      "effort.low": "Düşük (hızlı)",
      "effort.medium": "Orta",
      "effort.high": "Yüksek (titiz)",
      "input.placeholder": "ör. Her 30 saniyeye kırmızı marker koy",
      "input.hint": "Göndermek için Ctrl/Cmd+Enter",
      "cap.razor.on": "Bu Premiere sürümünde kesme (razor) kullanılabilir.",
      "cap.razor.off": "Kesme için Premiere 27.1+ gerekiyor. O zamana kadar Claude kesim noktalarına marker koyar.",
      "settings.templates": "Bu projenin yazı şablonu",
      "settings.templates.name": "Yeni şablonun adı",
      "btn.addTemplate": "Şablon yükle...",
      "btn.removeTemplate": "Sil",
      "templates.none": "Şablon yok: yazılar resim olarak eklenir",
      "templates.default": "Varsayılan şablon",
      "templates.needHelper": "Yazı şablonları için yardımcı program gerekli.",
      "templates.hint": "Claude bu projedeki yazılarda bu şablonu kullanır; metin Premiere'de düzenlenebilir kalır.",
      "templates.saved": "Bu proje için kaydedildi.",
      "templates.added": "Şablon eklendi ve bu proje için seçildi. Metin alanları: ",
      "templates.removed": "Şablon silindi.",
      "templates.noProject": "Önce bir proje aç.",
      "cap.media.on": "Yardımcı program bağlı: sessizlik/plan tespiti, kare ızgarası ve yazılar açık.",
      "cap.media.off": "Sessizlik/plan tespiti, kare ızgarası ve yazılar için yardımcı program (ffmpeg ile) gerekli.",
      "cap.whisper.on": "Whisper transkripti hazır.",
      "cap.whisper.off": "Whisper kurulu değil; Premiere'in kendi transkripti kullanılır.",
      "settings.helper.optional": "API anahtarı modunda isteğe bağlı: yardımcı program sessizlik ve plan tespiti, Whisper ve yazı ekler.",
      "msg.needKey": "Önce Ayarlar'dan Claude API anahtarını gir.",
      "msg.needToken": "Yardımcı programı başlat ve yazdığı eşleştirme anahtarını Ayarlar'a yapıştır.",
      "msg.confirm": "Claude {tool} işlemini yapmak istiyor. Devam edilsin mi?",
      "msg.declined": "Bu düzenlemeyi iptal ettin.",
      "msg.welcome": "Sekansında ne yapmak istediğini yaz: marker ekleme, medya içe aktarma, klip ekleme veya silme. Her düzenleme tek adımda geri alınır (Ctrl/Cmd+Z).",
      "msg.newChat": "Yeni sohbet başladı.",
    },
  };

  function detectLang() {
    try {
      const locale = require("uxp").host.uiLocale || "";
      if (/^tr/i.test(locale)) return "tr";
    } catch (e) {
      /* ignore */
    }
    try {
      if (/^tr/i.test(navigator.language || "")) return "tr";
    } catch (e) {
      /* ignore */
    }
    return "en";
  }

  const lang = detectLang();

  function t(key, vars) {
    let s = (STRINGS[lang] && STRINGS[lang][key]) || STRINGS.en[key] || key;
    if (vars) {
      Object.keys(vars).forEach(function (k) {
        s = s.replace("{" + k + "}", vars[k]);
      });
    }
    return s;
  }

  function apply(doc) {
    doc.querySelectorAll("[data-i18n]").forEach(function (el) {
      el.textContent = t(el.getAttribute("data-i18n"));
    });
    doc.querySelectorAll("[data-i18n-placeholder]").forEach(function (el) {
      el.setAttribute("placeholder", t(el.getAttribute("data-i18n-placeholder")));
    });
  }

  root.PCP_I18N = { t: t, apply: apply, lang: lang };
})(globalThis);
