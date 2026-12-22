/*
 * Leer en voz alta para el lector EPUB de Calibre-Web-Automated (epub.js).
 *
 * - Usa la Web Speech API del navegador: en Windows, las voces instaladas
 *   (SAPI/OneCore) y, en Edge, también las voces «Natural» de Microsoft.
 * - Resalta la frase (y la palabra, si la voz lo informa) con la CSS Custom
 *   Highlight API, sin tocar el DOM del libro: no rompe CFIs, marcadores ni
 *   otras extensiones que trabajen sobre el texto.
 * - Sigue la lectura pasando de página y de capítulo.
 * - Puede empezar en la página actual, en el texto seleccionado, en un punto
 *   que se señala con un clic («Desde aquí») o en un marcador.
 *
 * Se carga después de epub.js y epub-progress.js de CWA (ver read.html).
 * https://github.com/cervantesh/cwa-read-aloud — GPL-3.0-or-later.
 */
/* global reader, ePub */
(function () {
    "use strict";

    if (!("speechSynthesis" in window) || typeof window.SpeechSynthesisUtterance !== "function") {
        return;
    }
    if (!window.reader || !reader.rendition) {
        return;
    }

    var synth = window.speechSynthesis;
    var LS = "cwa.tts.";
    var HL_SENTENCE = "tts-sentence";
    var HL_WORD = "tts-word";
    var MAX_CHUNK = 320;

    var state = {
        open: false,
        playing: false,
        pickMode: false,
        gen: 0,            // generation: invalidates callbacks of old utterances
        contents: null,    // epub.js Contents being read
        sectionIndex: -1,
        sentences: [],
        idx: 0,
        navigating: 0,     // >0 while the extension itself moves the page
        voices: [],
        wordFollow: true,
        serverVoices: [],
        serverError: ""
    };

    // ------------------------------------------------------------------ utils

    // Interface language: the browser's main language (Spanish if it starts
    // with "es", English otherwise). localStorage "cwa.tts.lang" = "es" | "en"
    // overrides it.
    var UI_ES = (function () {
        var forced = "";
        try { forced = localStorage.getItem("cwa.tts.lang") || ""; } catch (e) { /* private mode */ }
        var l = forced || navigator.language || (navigator.languages || [])[0] || "en";
        return String(l).toLowerCase().indexOf("es") === 0;
    })();
    function t(es, en) {
        return UI_ES || !en ? es : en;
    }

    function store(key, value) {
        try { localStorage.setItem(LS + key, value); } catch (e) { /* private mode */ }
    }

    function load(key, fallback) {
        try {
            var v = localStorage.getItem(LS + key);
            return v === null ? fallback : v;
        } catch (e) { return fallback; }
    }

    function bookLang() {
        try {
            var l = reader.book.package.metadata.language;
            if (l) { return String(l).toLowerCase(); }
        } catch (e) { /* not loaded */ }
        return (navigator.language || "es").toLowerCase();
    }

    function langPrefix(l) {
        return String(l || "").toLowerCase().split(/[-_]/)[0];
    }

    function el(tag, attrs, children) {
        var n = document.createElement(tag);
        Object.keys(attrs || {}).forEach(function (k) {
            if (k === "text") { n.textContent = attrs[k]; } else { n.setAttribute(k, attrs[k]); }
        });
        (children || []).forEach(function (c) { n.appendChild(c); });
        return n;
    }

    // --------------------------------------------------------------- voices

    function voiceScore(v, prefix) {
        var s = 0;
        if (v.server) {
            // Local server voices rank just under Edge's Natural voices; paid
            // multilingual ones never become the default on their own.
            if (v.multi) { return 40; }
            return (langPrefix(v.lang) === prefix ? 100 : 0) + (v.local ? 10 : 0);
        }
        if (langPrefix(v.lang) === prefix) { s += 100; }
        if (/natural/i.test(v.name)) { s += 20; }
        if (/online/i.test(v.name)) { s += 5; }
        if (v.localService) { s += 1; }
        return s;
    }

    function refreshVoices() {
        var prefix = langPrefix(bookLang());
        var all = synth.getVoices().map(function (b) {
            return { uri: b.voiceURI, name: b.name, lang: b.lang, localService: b.localService, browser: b };
        }).concat((state.serverVoices || []).map(function (sv) {
            return { uri: "srv:" + sv.id, name: sv.name, lang: sv.lang === "multi" ? "" : sv.lang, multi: sv.lang === "multi",
                engine: sv.engine, local: !!sv.local, server: sv };
        }));
        state.voices = all.sort(function (a, b) {
            return voiceScore(b, prefix) - voiceScore(a, prefix) || a.name.localeCompare(b.name);
        });
        var pick = currentVoice();
        document.querySelectorAll("select.tts-voice-sel").forEach(function (sel) {
            sel.innerHTML = "";
            var groupSame = el("optgroup", { label: t("Idioma del libro", "Book language") });
            var groupOther = el("optgroup", { label: t("Otras voces", "Other voices") });
            state.voices.forEach(function (v) {
                var kind;
                if (v.server) {
                    kind = v.local ? t("servidor local", "local server") : t("servidor, en la nube", "server, cloud");
                } else {
                    kind = v.localService ? "Windows" : (/natural|online/i.test(v.name) ? "Edge" : t("en línea", "online"));
                }
                var lang = v.multi ? t("multilingüe", "multilingual") : v.lang;
                var o = el("option", { value: v.uri, text: v.name.replace(/^Microsoft /, "").replace(/ Online \(Natural\)/, " (Natural)") + " · " + lang + " · " + kind });
                (v.multi || langPrefix(v.lang) === prefix ? groupSame : groupOther).appendChild(o);
            });
            if (groupSame.children.length) { sel.appendChild(groupSame); }
            if (groupOther.children.length) { sel.appendChild(groupOther); }
            if (pick) { sel.value = pick.uri; }
        });
        var hint = document.getElementById("tts-voice-hint");
        if (hint) {
            var has = state.voices.some(function (v) { return v.multi || langPrefix(v.lang) === prefix; });
            hint.textContent = has ? "" : t(
                "No hay voces para el idioma de este libro en este navegador. En Edge salen las voces «Natural»; en Windows se añaden en Configuración › Hora e idioma › Voz.",
                "No voice for this book's language in this browser.");
        }
    }

    function currentVoice() {
        var saved = load("voice." + langPrefix(bookLang()), "");
        return state.voices.filter(function (v) { return v.uri === saved; })[0] || state.voices[0] || null;
    }

    function setVoice(uri) {
        store("voice." + langPrefix(bookLang()), uri);
        document.querySelectorAll("select.tts-voice-sel").forEach(function (s) { s.value = uri; });
        restartIfPlaying();
    }

    function setRate(r) {
        store("rate", String(r));
        document.querySelectorAll("input.tts-rate-in").forEach(function (i) { i.value = String(r); });
        document.querySelectorAll(".tts-rate-val").forEach(function (s) { s.textContent = parseFloat(r).toFixed(1) + "×"; });
        restartIfPlaying();
    }

    function setWordFollow(on) {
        state.wordFollow = !!on;
        store("word", on ? "1" : "0");
        document.querySelectorAll("input.tts-word-in").forEach(function (i) { i.checked = !!on; });
        if (!on) { clearWord(); }
    }

    var DEFAULT_COLORS = { sentence: "#ffcd28", word: "#ff8c00" };

    function colors() {
        return { sentence: load("color.sentence", DEFAULT_COLORS.sentence), word: load("color.word", DEFAULT_COLORS.word) };
    }

    function hexA(hex, a) {
        var m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
        if (!m) { return "rgba(255,205,40," + a + ")"; }
        var n = parseInt(m[1], 16);
        return "rgba(" + (n >> 16 & 255) + "," + (n >> 8 & 255) + "," + (n & 255) + "," + a + ")";
    }

    function docCss() {
        var c = colors();
        return "::highlight(" + HL_SENTENCE + "){background-color:" + hexA(c.sentence, 0.42) + ";color:inherit}" +
            "::highlight(" + HL_WORD + "){background-color:" + hexA(c.word, 0.65) + ";color:inherit}" +
            "html.tts-pick, html.tts-pick *{cursor:crosshair !important}" +
            ".tts-fallback-hl{background-color:" + hexA(c.sentence, 0.42) + "}";
    }

    function setColor(which, hex) {
        store("color." + which, hex);
        (reader.rendition.getContents() || []).forEach(function (c) {
            var st = c.document && c.document.getElementById("tts-style");
            if (st) { st.textContent = docCss(); }
        });
    }

    function currentRate() {
        var r = parseFloat(load("rate", "1"));
        return isNaN(r) ? 1 : Math.min(3, Math.max(0.5, r));
    }

    // ------------------------------------------------------- text segmenting

    var BLOCK_SKIP = "script,style,noscript,rt,rp,svg,math,head,title";

    function isBlock(elm, win) {
        var d = win.getComputedStyle(elm).display;
        return !(d === "inline" || d === "inline-block" || d === "contents" || d === "ruby" || d === "inline-flex");
    }

    function blockOf(node, win, cache) {
        var e = node.parentElement;
        while (e && e.tagName !== "BODY") {
            var known = cache.get(e);
            if (known === undefined) {
                known = isBlock(e, win);
                cache.set(e, known);
            }
            if (known) { return e; }
            e = e.parentElement;
        }
        return e;
    }

    function segmentText(text, lang) {
        var out = [];
        if (typeof Intl !== "undefined" && Intl.Segmenter) {
            var seg = new Intl.Segmenter(lang, { granularity: "sentence" });
            var it = seg.segment(text);
            for (var s of it) { out.push([s.index, s.index + s.segment.length]); }
        } else {
            var re = /[^.!?…]+(?:[.!?…]+["»”’)\]]*\s*|$)/g;
            var m;
            while ((m = re.exec(text)) !== null) {
                if (!m[0].length) { re.lastIndex++; continue; }
                out.push([m.index, m.index + m[0].length]);
            }
        }
        // Split very long sentences at pauses so the voice starts sooner and
        // pausing/skipping stays responsive.
        var res = [];
        out.forEach(function (p) {
            var a = p[0];
            var b = p[1];
            while (b - a > MAX_CHUNK) {
                var piece = text.slice(a, a + MAX_CHUNK);
                var cut = Math.max(piece.lastIndexOf("; "), piece.lastIndexOf(": "), piece.lastIndexOf(", "), piece.lastIndexOf(" — "));
                if (cut < MAX_CHUNK / 3) { cut = piece.lastIndexOf(" "); }
                if (cut <= 0) { cut = MAX_CHUNK - 1; }
                res.push([a, a + cut + 1]);
                a = a + cut + 1;
            }
            res.push([a, b]);
        });
        return res;
    }

    /** Text positions -> DOM positions for one block. */
    function locate(map, pos, preferEnd) {
        for (var i = 0; i < map.length; i++) {
            var m = map[i];
            var end = m.start + m.node.nodeValue.length;
            if (pos < end || (preferEnd && pos === end)) {
                return { node: m.node, offset: pos - m.start };
            }
        }
        var last = map[map.length - 1];
        return { node: last.node, offset: last.node.nodeValue.length };
    }

    function buildSentences(doc, lang) {
        var win = doc.defaultView;
        var body = doc.body;
        if (!body) { return []; }
        var walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT, {
            acceptNode: function (n) {
                if (!n.nodeValue || !/\S/.test(n.nodeValue)) { return NodeFilter.FILTER_REJECT; }
                var p = n.parentElement;
                if (!p || p.closest(BLOCK_SKIP)) { return NodeFilter.FILTER_REJECT; }
                if (p.closest("[aria-hidden='true'],[hidden]")) { return NodeFilter.FILTER_REJECT; }
                return NodeFilter.FILTER_ACCEPT;
            }
        });
        var cache = new Map();
        var blocks = [];
        var cur = null;
        var n;
        while ((n = walker.nextNode())) {
            var b = blockOf(n, win, cache);
            if (!cur || cur.block !== b) {
                cur = { block: b, map: [], text: "" };
                blocks.push(cur);
            }
            cur.map.push({ node: n, start: cur.text.length });
            cur.text += n.nodeValue;
        }
        var sentences = [];
        blocks.forEach(function (blk) {
            var blkLang = (blk.block && blk.block.closest("[lang]") && blk.block.closest("[lang]").getAttribute("lang")) || lang;
            segmentText(blk.text, blkLang).forEach(function (p) {
                var a = p[0];
                var e = p[1];
                // trim
                while (a < e && /\s/.test(blk.text[a])) { a++; }
                while (e > a && /\s/.test(blk.text[e - 1])) { e--; }
                var raw = blk.text.slice(a, e);
                if (!/[\p{L}\p{N}]/u.test(raw)) { return; }
                var s = locate(blk.map, a, false);
                var f = locate(blk.map, e, true);
                var r = doc.createRange();
                try {
                    r.setStart(s.node, s.offset);
                    r.setEnd(f.node, f.offset);
                } catch (err) { return; }
                sentences.push({
                    text: raw.replace(/\s/g, " "),
                    range: r,
                    map: blk.map,
                    base: a,
                    lang: blkLang
                });
            });
        });
        return sentences;
    }

    function rangeForSpan(sentence, from, to) {
        var doc = sentence.range.startContainer.ownerDocument;
        var s = locate(sentence.map, sentence.base + from, false);
        var e = locate(sentence.map, sentence.base + to, true);
        var r = doc.createRange();
        try {
            r.setStart(s.node, s.offset);
            r.setEnd(e.node, e.offset);
        } catch (err) { return null; }
        return r;
    }

    // ------------------------------------------------------------ highlight

    function ensureDocStyle(doc) {
        if (!doc || doc.getElementById("tts-style")) { return; }
        var st = doc.createElement("style");
        st.id = "tts-style";
        st.textContent = docCss();
        (doc.head || doc.documentElement).appendChild(st);
    }

    function registry(doc) {
        var w = doc && doc.defaultView;
        return w && w.CSS && w.CSS.highlights && typeof w.Highlight === "function" ? w : null;
    }

    var fallbackCfi = null;

    function clearHighlights() {
        (reader.rendition.getContents() || []).forEach(function (c) {
            var w = registry(c.document);
            if (w) {
                w.CSS.highlights.delete(HL_SENTENCE);
                w.CSS.highlights.delete(HL_WORD);
            }
        });
        if (fallbackCfi) {
            try { reader.rendition.annotations.remove(fallbackCfi, "highlight"); } catch (e) { /* gone */ }
            fallbackCfi = null;
        }
    }

    function highlightSentence(sentence) {
        var doc = sentence.range.startContainer.ownerDocument;
        ensureDocStyle(doc);
        var w = registry(doc);
        if (w) {
            w.CSS.highlights.set(HL_SENTENCE, new w.Highlight(sentence.range));
            w.CSS.highlights.delete(HL_WORD);
        } else if (state.contents) {
            try {
                if (fallbackCfi) { reader.rendition.annotations.remove(fallbackCfi, "highlight"); }
                fallbackCfi = state.contents.cfiFromRange(sentence.range);
                reader.rendition.annotations.highlight(fallbackCfi, {}, null, "tts-fallback-hl");
            } catch (e) { fallbackCfi = null; }
        }
    }

    function highlightWord(range) {
        var doc = range.startContainer.ownerDocument;
        var w = registry(doc);
        if (w) { w.CSS.highlights.set(HL_WORD, new w.Highlight(range)); }
    }

    // ---------------------------------------------------- page following

    function cfiCompare(a, b) {
        try { return new ePub.CFI().compare(a, b); } catch (e) { return 0; }
    }

    /** Make sure the start of `range` is on screen; turn the page if not. */
    function follow(range) {
        if (!state.contents || state.navigating) { return Promise.resolve(); }
        var cfi;
        try {
            var r = range.cloneRange();
            r.collapse(true);
            cfi = state.contents.cfiFromRange(r);
        } catch (e) { return Promise.resolve(); }
        var loc = reader.rendition.currentLocation();
        if (!loc || !loc.start || !loc.end) { return Promise.resolve(); }
        if (loc.start.index !== state.sectionIndex) { return Promise.resolve(); }
        var after = cfiCompare(cfi, loc.end.cfi) > 0;
        var before = cfiCompare(cfi, loc.start.cfi) < 0;
        if (!after && !before) {
            return Promise.resolve();
        }
        // Turn pages like the reader does, so two-column spreads stay aligned;
        // jump with display() only when the text is further away.
        return navigate(function () {
            return (after ? reader.rendition.next() : reader.rendition.prev()).then(function () {
                var l = reader.rendition.currentLocation();
                if (!l || !l.start || !l.end || l.start.index !== state.sectionIndex) { return null; }
                if (cfiCompare(cfi, l.end.cfi) > 0 || cfiCompare(cfi, l.start.cfi) < 0) {
                    return reader.rendition.display(cfi);
                }
                return null;
            });
        });
    }

    function navigate(fn) {
        state.navigating++;
        var done = function () {
            setTimeout(function () { state.navigating = Math.max(0, state.navigating - 1); }, 250);
        };
        return Promise.resolve().then(fn).then(done, function (e) { done(); throw e; });
    }

    // --------------------------------------------------------------- speaking

    function contentsFor(index) {
        var all = reader.rendition.getContents() || [];
        for (var i = 0; i < all.length; i++) {
            if (all[i].sectionIndex === index) { return all[i]; }
        }
        return all[0] || null;
    }

    function prepareSection(contents) {
        state.contents = contents;
        state.sectionIndex = contents.sectionIndex;
        ensureDocStyle(contents.document);
        attachDoc(contents);
        state.sentences = buildSentences(contents.document, bookLang());
    }

    /** First sentence that contains or follows the DOM point. */
    function indexAtPoint(node, offset) {
        var list = state.sentences;
        for (var i = 0; i < list.length; i++) {
            var c;
            try { c = list[i].range.comparePoint(node, offset); } catch (e) { continue; }
            if (c <= 0) { return i; }
        }
        return list.length;
    }

    // iOS Safari only lets a page speak when speak() runs inside a tap. Speaking
    // a silent utterance during the first tap unlocks it for later, async calls
    // (bookmark jumps, page turns, the next sentence).
    var unlocked = false;
    function unlockSpeech() {
        if (unlocked) { return; }
        unlocked = true;
        try {
            var u = new SpeechSynthesisUtterance(" ");
            u.volume = 0;
            synth.speak(u);
        } catch (e) { /* ignore */ }
        // Same for the <audio> element used by server voices.
        try {
            var a = getAudio();
            a.src = SILENT_WAV;
            var p = a.play();
            if (p && p.catch) { p.catch(function () { /* ignore */ }); }
        } catch (e) { /* ignore */ }
    }

    function cancelSpeech() {
        synth.cancel();
        stopAudio();
    }

    // ------------------------------------------------- server voices (gateway)

    var SILENT_WAV = "data:audio/wav;base64,UklGRsQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YaAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    var audio = null;
    var wordTimer = 0;
    var speechCache = [];   // [{key, promise}], newest last

    function getAudio() {
        if (!audio) {
            audio = new Audio();
            audio.preload = "auto";
        }
        return audio;
    }

    function stopAudio() {
        if (wordTimer) { clearTimeout(wordTimer); wordTimer = 0; }
        if (audio) {
            audio.onended = null;
            audio.onerror = null;
            try { audio.pause(); } catch (e) { /* ignore */ }
        }
    }

    function gatewayUrl() {
        return load("gateway", "").replace(/\/+$/, "");
    }

    function gatewayHeaders() {
        var h = { "Content-Type": "application/json" };
        var tok = load("gatewayToken", "");
        if (tok) { h["X-Gateway-Token"] = tok; }
        return h;
    }

    function gatewayFetch(path, body) {
        return fetch(gatewayUrl() + path, {
            method: body ? "POST" : "GET",
            headers: gatewayHeaders(),
            body: body ? JSON.stringify(body) : undefined
        }).then(function (r) {
            return r.json().catch(function () { return {}; }).then(function (d) {
                if (!r.ok) { throw new Error(d.error || ("HTTP " + r.status)); }
                return d;
            });
        });
    }

    function loadServerVoices() {
        state.serverVoices = [];
        state.serverError = "";
        if (!gatewayUrl()) {
            refreshVoices();
            return Promise.resolve(0);
        }
        return gatewayFetch("/v1/voices").then(function (d) {
            state.serverVoices = d.voices || [];
            refreshVoices();
            return state.serverVoices.length;
        }, function (err) {
            state.serverError = err.message || String(err);
            refreshVoices();
            throw err;
        });
    }

    function fetchSpeech(voice, text) {
        var key = voice.server.id + "\u0000" + text;
        for (var i = 0; i < speechCache.length; i++) {
            if (speechCache[i].key === key) { return speechCache[i].promise; }
        }
        var promise = gatewayFetch("/v1/speak", { voice: voice.server.id, text: text }).then(function (d) {
            var bin = atob(d.audio || "");
            var bytes = new Uint8Array(bin.length);
            for (var j = 0; j < bin.length; j++) { bytes[j] = bin.charCodeAt(j); }
            return { url: URL.createObjectURL(new Blob([bytes], { type: d.mime || "audio/wav" })), words: d.words || [] };
        });
        var entry = { key: key, promise: promise };
        speechCache.push(entry);
        promise.catch(function () {
            var k = speechCache.indexOf(entry);
            if (k !== -1) { speechCache.splice(k, 1); }
        });
        while (speechCache.length > 6) {
            speechCache.shift().promise.then(function (sp) { URL.revokeObjectURL(sp.url); }, function () { /* ignore */ });
        }
        return promise;
    }

    function speakServer(sentence, gen, voice) {
        fetchSpeech(voice, sentence.text).then(function (sp) {
            if (gen !== state.gen || !state.playing) { return; }
            var a = getAudio();
            a.onended = function () {
                if (gen !== state.gen || !state.playing) { return; }
                state.idx++;
                speakCurrent();
            };
            a.onerror = function () {
                if (gen !== state.gen) { return; }
                setStatus(t("No se pudo reproducir el audio del servidor de voces.", "Could not play the voice server's audio."));
                pause();
            };
            a.src = sp.url;
            a.playbackRate = currentRate();
            a.preservesPitch = true;
            a.webkitPreservesPitch = true;
            var p = a.play();
            if (p && p.catch) {
                p.catch(function () {
                    if (gen !== state.gen) { return; }
                    setStatus(t("El navegador no dejó reproducir el audio: toca ▶.", "The browser blocked audio playback: tap ▶."));
                    pause();
                });
            }
            followWords(sentence, sp.words, gen);
            var next = state.sentences[state.idx + 1];
            if (next) { fetchSpeech(voice, next.text).catch(function () { /* retried when needed */ }); }
        }, function (err) {
            if (gen !== state.gen) { return; }
            setStatus(t("Servidor de voces: ", "Voice server: ") + (err.message || err));
            pause();
        });
    }

    function followWords(sentence, words, gen) {
        var last = -1;
        function tick() {
            if (gen !== state.gen || !audio) { wordTimer = 0; return; }
            if (state.wordFollow && words.length) {
                var ms = audio.currentTime * 1000;
                var i = last;
                while (i + 1 < words.length && words[i + 1][2] <= ms) { i++; }
                if (i !== last && i >= 0) {
                    last = i;
                    var r = rangeForSpan(sentence, words[i][0], words[i][1]);
                    if (r) {
                        highlightWord(r);
                        follow(r);
                    }
                }
            }
            wordTimer = setTimeout(tick, 40);
        }
        // A timer, not requestAnimationFrame: rAF stops when the page is hidden
        // or covered, and the words must keep pace with the audio.
        if (wordTimer) { clearTimeout(wordTimer); }
        wordTimer = setTimeout(tick, 0);
    }

    function speakCurrent() {
        var gen = ++state.gen;
        var busy = synth.speaking || synth.pending;
        cancelSpeech();
        if (state.idx >= state.sentences.length) {
            nextSection(gen);
            return;
        }
        var sentence = state.sentences[state.idx];
        highlightSentence(sentence);
        follow(sentence.range);
        updateUi();

        var v = currentVoice();
        if (v && v.server) {
            speakServer(sentence, gen, v);
            return;
        }
        var u = new SpeechSynthesisUtterance(sentence.text);
        if (v) { u.voice = v.browser; u.lang = v.lang; } else { u.lang = sentence.lang; }
        u.rate = currentRate();
        u.onboundary = function (ev) {
            if (gen !== state.gen || ev.name !== "word" || !state.wordFollow) { return; }
            var start = ev.charIndex;
            var len = ev.charLength;
            if (!len) {
                var m = /^[\p{L}\p{N}'’-]+/u.exec(sentence.text.slice(start));
                len = m ? m[0].length : 1;
            }
            var r = rangeForSpan(sentence, start, start + len);
            if (r) {
                highlightWord(r);
                follow(r);
            }
        };
        u.onend = function () {
            if (gen !== state.gen || !state.playing) { return; }
            state.idx++;
            speakCurrent();
        };
        u.onerror = function (ev) {
            if (gen !== state.gen) { return; }
            if (ev.error === "interrupted" || ev.error === "canceled") { return; }
            console.warn("[tts] error de síntesis:", ev.error);
            state.idx++;
            setTimeout(function () { if (gen === state.gen && state.playing) { speakCurrent(); } }, 200);
        };
        // Chromium sometimes drops a speak() right after cancel(), so wait a
        // little when something was playing; otherwise speak at once, which
        // keeps the call inside the user's tap (needed by iOS Safari).
        if (!busy) {
            synth.speak(u);
            return;
        }
        setTimeout(function () {
            if (gen === state.gen && state.playing) { synth.speak(u); }
        }, 60);
    }

    function nextSection(gen) {
        var spine = reader.book.spine;
        var i = state.sectionIndex + 1;
        var item = spine.get(i);
        while (item && item.linear === "no") { item = spine.get(++i); }
        if (!item) {
            stop();
            setStatus(t("Fin del libro.", "End of book."));
            return;
        }
        clearHighlights();
        navigate(function () { return reader.rendition.display(item.href); }).then(function () {
            if (gen !== state.gen || !state.playing) { return; }
            var c = contentsFor(item.index);
            if (!c) { stop(); return; }
            prepareSection(c);
            state.idx = 0;
            speakCurrent();
        });
    }

    function startAt(contents, node, offset) {
        prepareSection(contents);
        state.idx = node ? indexAtPoint(node, offset) : 0;
        state.playing = true;
        setStatus("");
        speakCurrent();
    }

    function startFromCfi(cfi) {
        return navigate(function () { return reader.rendition.display(cfi); }).then(function () {
            var loc = reader.rendition.currentLocation();
            var c = contentsFor(loc && loc.start ? loc.start.index : -1);
            if (!c) { return; }
            var r = null;
            try { r = c.range(cfi); } catch (e) { r = null; }
            startAt(c, r ? r.startContainer : null, r ? r.startOffset : 0);
        });
    }

    function startFromPage() {
        var loc = reader.rendition.currentLocation();
        if (!loc || !loc.start) { return; }
        var c = contentsFor(loc.start.index);
        if (!c) { return; }
        var r = null;
        try { r = c.range(loc.start.cfi); } catch (e) { r = null; }
        startAt(c, r ? r.startContainer : null, r ? r.startOffset : 0);
    }

    function selectionStart() {
        var all = reader.rendition.getContents() || [];
        for (var i = 0; i < all.length; i++) {
            var sel = all[i].window.getSelection();
            if (sel && sel.rangeCount && !sel.isCollapsed && /\S/.test(sel.toString())) {
                var r = sel.getRangeAt(0);
                return { contents: all[i], node: r.startContainer, offset: r.startOffset };
            }
        }
        return null;
    }

    function play() {
        if (state.playing) { return; }
        if (!state.voices.length) { refreshVoices(); }
        var sel = selectionStart();
        if (sel) {
            sel.contents.window.getSelection().removeAllRanges();
            startAt(sel.contents, sel.node, sel.offset);
            return;
        }
        // Resume where we paused if that text is still on screen.
        if (state.contents && state.sentences.length && contentsStillShown()) {
            state.playing = true;
            speakCurrent();
            return;
        }
        startFromPage();
    }

    function contentsStillShown() {
        var all = reader.rendition.getContents() || [];
        return all.indexOf(state.contents) !== -1 && state.contents.document &&
            state.contents.document.body && state.contents.document.body.isConnected;
    }

    function pause() {
        state.playing = false;
        state.gen++;
        cancelSpeech();
        updateUi();
    }

    function stop() {
        state.playing = false;
        state.gen++;
        cancelSpeech();
        clearHighlights();
        state.sentences = [];
        state.contents = null;
        state.idx = 0;
        setPickMode(false);
        updateUi();
    }

    function skip(delta) {
        if (!state.sentences.length) { return; }
        state.idx = Math.max(0, Math.min(state.sentences.length - 1, state.idx + delta));
        if (state.playing) {
            speakCurrent();
        } else {
            highlightSentence(state.sentences[state.idx]);
            follow(state.sentences[state.idx].range);
            updateUi();
        }
    }

    function restartIfPlaying() {
        if (state.playing) { speakCurrent(); }
    }

    // ----------------------------------------------------------- pick mode

    var attached = new WeakSet();

    function attachDoc(contents) {
        var doc = contents && contents.document;
        if (!doc || attached.has(doc)) { return; }
        attached.add(doc);
        ensureDocStyle(doc);
        doc.addEventListener("click", function (ev) {
            if (!state.pickMode) { return; }
            ev.preventDefault();
            ev.stopPropagation();
            var node = null;
            var offset = 0;
            if (doc.caretPositionFromPoint) {
                var p = doc.caretPositionFromPoint(ev.clientX, ev.clientY);
                if (p) { node = p.offsetNode; offset = p.offset; }
            } else if (doc.caretRangeFromPoint) {
                var r = doc.caretRangeFromPoint(ev.clientX, ev.clientY);
                if (r) { node = r.startContainer; offset = r.startOffset; }
            }
            setPickMode(false);
            if (!node) { return; }
            state.playing = false;
            state.gen++;
            cancelSpeech();
            startAt(contents, node, offset);
        }, true);
    }

    function setPickMode(on) {
        state.pickMode = !!on;
        (reader.rendition.getContents() || []).forEach(function (c) {
            attachDoc(c);
            c.document.documentElement.classList.toggle("tts-pick", state.pickMode);
        });
        var b = document.getElementById("tts-pick");
        if (b) { b.classList.toggle("on", state.pickMode); }
        setStatus(state.pickMode ? t("Haz clic en el texto donde quieres empezar.", "Click the text where reading should start.") : "");
    }

    // ------------------------------------------------------------ bookmarks

    function chapterName(item) {
        if (!item || !reader.book.navigation) { return ""; }
        var clean = function (h) {
            h = String(h || "").split("#")[0];
            try { return decodeURIComponent(h); } catch (e) { return h; }
        };
        var base = clean(item.href);
        var found = "";
        (function walk(list) {
            (list || []).forEach(function (n) {
                if (found) { return; }
                var h = clean(n.href);
                if (h && (h === base || base.slice(-h.length) === h || h.slice(-base.length) === base)) {
                    found = String(n.label || "").trim();
                }
                walk(n.subitems);
            });
        })(reader.book.navigation.toc);
        return found;
    }

    function fillBookmarks() {
        var sel = document.getElementById("tts-from");
        if (!sel) { return; }
        var keep = sel.value;
        sel.innerHTML = "";
        sel.appendChild(el("option", { value: "", text: t("Empezar en…", "Start at…") }));
        sel.appendChild(el("option", { value: "@page", text: t("Página actual", "Current page") }));
        sel.appendChild(el("option", { value: "@pick", text: t("Un punto que señale (clic)", "A point I click") }));
        var marks = (reader.settings && reader.settings.bookmarks) || [];
        marks.filter(Boolean).forEach(function (cfi, i) {
            var label = t("Marcador", "Bookmark") + " " + (i + 1);
            try {
                if (window.epub && epub.locations && epub.locations.length && epub.locations.length()) {
                    var pct = Math.round(epub.locations.percentageFromCfi(cfi) * 100);
                    if (pct > 0) { label += " · " + pct + "%"; }
                }
                var name = chapterName(reader.book.spine.get(cfi));
                if (name) { label += " · " + name; }
            } catch (e) { /* label stays short */ }
            sel.appendChild(el("option", { value: cfi, text: label }));
        });
        if (!marks.filter(Boolean).length) {
            sel.appendChild(el("option", { value: "", disabled: "disabled", text: t("(sin marcadores: usa el icono de marcador)", "(no bookmarks yet)") }));
        }
        sel.value = keep && sel.querySelector("option[value='" + CSS.escape(keep) + "']") ? keep : "";
    }

    function onFromChange(ev) {
        var v = ev.target.value;
        ev.target.value = "";
        if (!v) { return; }
        state.playing = false;
        state.gen++;
        cancelSpeech();
        clearHighlights();
        if (v === "@page") { startFromPage(); return; }
        if (v === "@pick") { setPickMode(true); return; }
        startFromCfi(v);
    }

    // -------------------------------------------------------------------- UI

    var ICON_SPEAKER = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z"/></svg>';

    function injectCss() {
        var css =
            "#tts-toggle{display:inline-flex !important;align-items:center;justify-content:center;vertical-align:top;color:inherit;cursor:pointer}" +
            "#tts-toggle.on{opacity:1 !important;color:#c77700}" +
            "#tts-bar{position:fixed;left:50%;bottom:12px;transform:translateX(-50%);z-index:1000;display:none;" +
            "align-items:center;gap:6px;flex-wrap:wrap;justify-content:center;max-width:calc(100vw - 24px);" +
            "padding:8px 10px;border-radius:10px;background:rgba(40,40,40,.94);color:#f2f2f2;" +
            "font:14px/1.2 system-ui,-apple-system,'Segoe UI',sans-serif;box-shadow:0 4px 18px rgba(0,0,0,.35)}" +
            "#tts-bar.open{display:flex}" +
            "#tts-bar button,#tts-bar select{font:inherit;color:inherit;background:#555;border:1px solid #6a6a6a;border-radius:6px;padding:5px 8px;cursor:pointer}" +
            "#tts-bar button:hover{background:#666}" +
            "#tts-bar button.on{background:#c77700;border-color:#e08a00}" +
            "#tts-bar #tts-play{min-width:44px;font-size:16px}" +
            "#tts-bar select{max-width:230px}" +
            "#tts-bar label{display:inline-flex;align-items:center;gap:4px;white-space:nowrap}" +
            "#tts-bar input[type=range]{width:90px}" +
            "#tts-status{flex-basis:100%;text-align:center;font-size:12px;opacity:.85;min-height:0}" +
            "#tts-status:empty{display:none}" +
            "#tts-settings{margin-top:12px;padding-top:8px;border-top:1px solid rgba(0,0,0,.15)}" +
            "#tts-settings h4{margin:4px 0 8px}" +
            "#tts-settings .tts-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:6px 0}" +
            "#tts-settings select{max-width:100%}" +
            "#tts-settings input[type=range]{width:160px}" +
            "#tts-voice-hint{font-size:12px;opacity:.8}#tts-voice-hint:empty{display:none}" +
            // Phones and narrow windows: full-width bar docked at the bottom,
            // bigger touch targets, 16px controls (iOS zooms smaller inputs).
            "@media (max-width:640px){" +
            "#tts-bar{left:0;right:0;bottom:0;transform:none;max-width:none;border-radius:12px 12px 0 0;gap:6px;" +
            "padding:8px 8px calc(8px + env(safe-area-inset-bottom));font-size:16px}" +
            "#tts-bar button,#tts-bar select{min-height:40px;font-size:16px}" +
            "#tts-bar button{min-width:44px}" +
            "#tts-bar .tts-pick-txt,#tts-bar .tts-word-txt{display:none}" +
            "#tts-bar select{flex:1 1 40%;max-width:none;min-width:0}" +
            "#tts-bar label.tts-rate{flex:1 1 60%}" +
            "#tts-bar label.tts-rate input[type=range]{flex:1;width:auto}" +
            "#tts-settings select{font-size:16px}" +
            "}";
        document.head.appendChild(el("style", { id: "tts-css", text: css }));
    }

    function button(id, text, title) {
        return el("button", { type: "button", id: id, title: title, "aria-label": title, text: text });
    }

    function buildUi() {
        injectCss();

        var toggle = el("a", { id: "tts-toggle", title: t("Leer en voz alta", "Read aloud"), role: "button", tabindex: "0" });
        toggle.innerHTML = ICON_SPEAKER;
        var controls = document.getElementById("title-controls");
        if (controls) { controls.insertBefore(toggle, controls.firstChild); } else { document.body.appendChild(toggle); }
        toggle.addEventListener("click", function () { setOpen(!state.open); });
        toggle.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setOpen(!state.open); } });

        state.wordFollow = load("word", "1") === "1";

        var bar = el("div", { id: "tts-bar", role: "toolbar", "aria-label": t("Lectura en voz alta", "Read aloud") }, [
            button("tts-prev", "⏮", t("Frase anterior", "Previous sentence")),
            button("tts-play", "▶", t("Leer / pausar (desde la selección si hay texto seleccionado)", "Play / pause")),
            button("tts-next", "⏭", t("Frase siguiente", "Next sentence")),
            button("tts-stop", "■", t("Parar", "Stop")),
            el("button", { type: "button", id: "tts-pick", title: t("Señala con un clic dónde empezar", "Click where to start"), "aria-label": t("Desde aquí", "From here") },
                [el("span", { text: "👆" }), el("span", { "class": "tts-pick-txt", text: " " + t("Desde aquí", "From here") })]),
            el("select", { id: "tts-from", title: t("Empezar en la página, en un punto o en un marcador", "Start at page, point or bookmark") }),
            el("select", { id: "tts-voice", "class": "tts-voice-sel", title: t("Voz", "Voice") }),
            el("label", { "class": "tts-rate", title: t("Velocidad", "Speed") }, [el("span", { text: "🐢" }), rateInput(), el("span", { "class": "tts-rate-val" })]),
            el("label", { title: t("Resaltar también la palabra", "Also highlight the word") }, [wordInput(), el("span", { "class": "tts-word-txt", text: t("palabra", "word") })]),
            button("tts-close", "✕", t("Cerrar", "Close")),
            el("div", { id: "tts-status", "aria-live": "polite" })
        ]);
        document.body.appendChild(bar);
        buildSettings();

        bar.addEventListener("click", unlockSpeech, true);
        bar.addEventListener("change", unlockSpeech, true);
        document.getElementById("tts-play").addEventListener("click", function () { if (state.playing) { pause(); } else { play(); } });
        document.getElementById("tts-stop").addEventListener("click", stop);
        document.getElementById("tts-prev").addEventListener("click", function () { skip(-1); });
        document.getElementById("tts-next").addEventListener("click", function () { skip(1); });
        document.getElementById("tts-pick").addEventListener("click", function () { setPickMode(!state.pickMode); });
        document.getElementById("tts-close").addEventListener("click", function () { setOpen(false); });
        document.getElementById("tts-from").addEventListener("focus", fillBookmarks);
        document.getElementById("tts-from").addEventListener("mousedown", fillBookmarks);
        document.getElementById("tts-from").addEventListener("change", onFromChange);
        document.querySelectorAll("select.tts-voice-sel").forEach(function (sel) {
            sel.addEventListener("change", function (e) { setVoice(e.target.value); });
        });
        document.querySelectorAll(".tts-rate-val").forEach(function (s) { s.textContent = currentRate().toFixed(1) + "×"; });

        fillBookmarks();
        refreshVoices();
        if (gatewayUrl()) { loadServerVoices().catch(function () { /* shown in settings */ }); }
        if (typeof synth.addEventListener === "function") {
            synth.addEventListener("voiceschanged", refreshVoices);
        } else {
            synth.onvoiceschanged = refreshVoices;
        }
        // El idioma del libro se conoce cuando termina de abrirse.
        if (reader.book && reader.book.ready && reader.book.ready.then) {
            reader.book.ready.then(refreshVoices);
        }
        var gear = document.getElementById("setting");
        if (gear) { gear.addEventListener("click", refreshVoices); }
        if (load("autoopen", "0") === "1") { setOpen(true); }
    }

    function rateInput() {
        var r = el("input", { type: "range", "class": "tts-rate-in", min: "0.5", max: "2.5", step: "0.1", value: String(currentRate()), title: t("Velocidad", "Speed") });
        r.addEventListener("input", function () {
            document.querySelectorAll(".tts-rate-val").forEach(function (s) { s.textContent = parseFloat(r.value).toFixed(1) + "×"; });
        });
        r.addEventListener("change", function () { setRate(r.value); });
        return r;
    }

    function wordInput() {
        var c = el("input", { type: "checkbox", "class": "tts-word-in" });
        c.checked = state.wordFollow;
        c.addEventListener("change", function () { setWordFollow(c.checked); });
        return c;
    }

    /** Sección «Lectura en voz alta» dentro de Ajustes (⚙) del lector. */
    function gatewayRow() {
        var url = el("input", { type: "url", id: "tts-gw-url", placeholder: "https://tts.example.net", value: load("gateway", ""), size: "34" });
        var tok = el("input", { type: "password", id: "tts-gw-token", placeholder: t("clave (opcional)", "token (optional)"), value: load("gatewayToken", ""), size: "14" });
        var btn = el("button", { type: "button", id: "tts-gw-connect", text: t("Conectar", "Connect") });
        var status = el("span", { id: "tts-gw-status" });
        btn.addEventListener("click", function () {
            store("gateway", url.value.trim());
            store("gatewayToken", tok.value.trim());
            if (!url.value.trim()) {
                loadServerVoices();
                status.textContent = t("Sin servidor de voces.", "No voice server.");
                return;
            }
            status.textContent = t("Conectando…", "Connecting…");
            loadServerVoices().then(function (n) {
                status.textContent = t("Conectado: ", "Connected: ") + n + " " + t("voces", "voices");
            }, function (err) {
                status.textContent = t("Error: ", "Error: ") + (err.message || err);
            });
        });
        return el("div", { "class": "tts-row", title: t("Servicio opcional con más motores de voz (Piper, ElevenLabs). Ver el README del proyecto.",
            "Optional service with more voice engines (Piper, ElevenLabs). See the project's README.") }, [
            el("span", { text: t("Servidor de voces", "Voice server") + ": " }), url, tok, btn, status
        ]);
    }

    function buildSettings() {
        var content = document.querySelector("#settings-modal .md-content");
        if (!content) { return; }
        var c = colors();
        var sentenceColor = el("input", { type: "color", id: "tts-color-sentence", value: c.sentence });
        var wordColor = el("input", { type: "color", id: "tts-color-word", value: c.word });
        sentenceColor.addEventListener("input", function () { setColor("sentence", sentenceColor.value); });
        wordColor.addEventListener("input", function () { setColor("word", wordColor.value); });
        var auto = el("input", { type: "checkbox", id: "tts-autoopen" });
        auto.checked = load("autoopen", "0") === "1";
        auto.addEventListener("change", function () { store("autoopen", auto.checked ? "1" : "0"); });
        var reset = el("button", { type: "button", id: "tts-reset-colors", text: t("Colores por defecto", "Default colours") });
        reset.addEventListener("click", function () {
            sentenceColor.value = DEFAULT_COLORS.sentence;
            wordColor.value = DEFAULT_COLORS.word;
            setColor("sentence", DEFAULT_COLORS.sentence);
            setColor("word", DEFAULT_COLORS.word);
        });
        var section = el("div", { "class": "form-group", id: "tts-settings" }, [
            el("h4", { text: "🔊 " + t("Lectura en voz alta", "Read aloud") }),
            el("label", { "class": "tts-row" }, [el("span", { text: t("Voz", "Voice") + ": " }), el("select", { id: "tts-voice-settings", "class": "tts-voice-sel" })]),
            el("div", { id: "tts-voice-hint" }),
            el("label", { "class": "tts-row" }, [el("span", { text: t("Velocidad", "Speed") + ": " }), rateInput(), el("span", { "class": "tts-rate-val" })]),
            el("label", { "class": "tts-row" }, [wordInput(), el("span", { text: " " + t("Resaltar también la palabra que se lee", "Also highlight the current word") })]),
            el("label", { "class": "tts-row" }, [el("span", { text: t("Color de la frase", "Sentence colour") + ": " }), sentenceColor,
                el("span", { text: "  " + t("Color de la palabra", "Word colour") + ": " }), wordColor, el("span", { text: " " }), reset]),
            el("label", { "class": "tts-row" }, [auto, el("span", { text: " " + t("Abrir la barra de lectura al entrar en un libro", "Open the read-aloud bar when a book opens") })]),
            gatewayRow()
        ]);
        var closer = content.querySelector(".closer");
        content.insertBefore(section, closer || null);
    }

    function clearWord() {
        (reader.rendition.getContents() || []).forEach(function (c) {
            var w = registry(c.document);
            if (w) { w.CSS.highlights.delete(HL_WORD); }
        });
    }

    function setOpen(open) {
        state.open = open;
        document.getElementById("tts-bar").classList.toggle("open", open);
        document.getElementById("tts-toggle").classList.toggle("on", open);
        if (open) { refreshVoices(); fillBookmarks(); } else { stop(); }
    }

    function setStatus(msg) {
        var s = document.getElementById("tts-status");
        if (s) { s.textContent = msg || ""; }
    }

    function updateUi() {
        var p = document.getElementById("tts-play");
        if (!p) { return; }
        p.textContent = state.playing ? "⏸" : "▶";
        p.title = state.playing ? t("Pausar", "Pause") : t("Leer (desde la selección si hay texto seleccionado)", "Play");
        if (state.sentences.length && state.playing) {
            setStatus("");
        }
    }

    // ----------------------------------------------------------- lifecycle

    reader.rendition.hooks.content.register(function (contents) { attachDoc(contents); });

    // If the reader moves on its own (arrows, TOC, swipe) while reading,
    // continue from the new page instead of reading text that is gone.
    reader.rendition.on("relocated", function () {
        if (state.navigating || !state.playing) { return; }
        var loc = reader.rendition.currentLocation();
        if (!loc || !loc.start) { return; }
        var cur = state.sentences[state.idx];
        var stillVisible = false;
        if (cur && contentsStillShown() && loc.start.index === state.sectionIndex) {
            try {
                var r = cur.range.cloneRange();
                r.collapse(true);
                var cfi = state.contents.cfiFromRange(r);
                stillVisible = cfiCompare(cfi, loc.start.cfi) >= 0 && cfiCompare(cfi, loc.end.cfi) <= 0;
            } catch (e) { stillVisible = false; }
        }
        if (!stillVisible) {
            state.gen++;
            cancelSpeech();
            clearHighlights();
            startFromPage();
        }
    });

    window.addEventListener("beforeunload", function () { cancelSpeech(); });

    reader.on && reader.on("reader:bookmarked", fillBookmarks);
    reader.on && reader.on("reader:unbookmarked", fillBookmarks);

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", buildUi);
    } else {
        buildUi();
    }

    // Small API for debugging and tests.
    window.cwaTts = {
        play: play, pause: pause, stop: stop, skip: skip,
        startFromCfi: startFromCfi, startFromPage: startFromPage, setPickMode: setPickMode,
        state: state, buildSentences: buildSentences
    };
})();
