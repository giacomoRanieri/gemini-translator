# Gemini Live Translator

Applicazione desktop macOS in stile sottotitoli (finestra piccola, semi-trasparente e sempre in primo piano) che traduce in tempo reale ciò che dici in **inglese** tramite **Gemini 4 Live Translate** (`gemini-4-live-translate`).

## Perché un piccolo buffer?

`gemini-4-live-translate` gestisce già al suo interno una finestra semantica di anticipo (~1–2 secondi) per tradurre in modo naturale, quindi aggiungere un ritardo artificiale di diversi secondi peggiorerebbe la reattività. L'app usa invece due buffer mirati:

1. **Buffer audio pre-roll (`PreRollBuffer`, fino a 1,5 s) + chunk da 100 ms (`PcmChunker`)**: invia blocchi PCM mono 16 kHz da 100 ms esatti (3.200 byte) e trattiene in memoria i primi frame mentre la sessione WebSocket si connette o si riconnette (su `goAway`), evitando il taglio delle prime parole.
2. **Buffer sottotitoli (`SubtitleBuffer` + debounce ~150 ms)**: aggrega i frammenti incrementali della trascrizione tradotta, normalizza gli spazi prima della punteggiatura ed evita sfarfallii mostrando una finestra scorrevole pulita a 2 righe.

## Requisiti e Avvio

1. Imposta la tua chiave API Gemini nella variabile d'ambiente `GEMINI_API_KEY` oppure in un file `.env` / `.env.local` nella cartella del progetto (vedi `.env.example`):

   ```bash
   cp .env.example .env.local
   # Inserisci GEMINI_API_KEY=...
   ```

2. Installa le dipendenze (se non già installate) e avvia l'app:

   ```bash
   npm install
   npm start
   ```

3. Premi **Avvia** per iniziare a parlare e **Stop** per chiudere la sessione in modo pulito (svuotando gli ultimi frammenti di traduzione). Puoi trascinare la finestra ovunque sullo schermo.

## Overlay sopra presentazioni a tutto schermo (macOS)

La finestra usa activation policy `accessory`, livello `screen-saver`, `showInactive()` e `visibleOnFullScreen: true` per rimanere visibile in basso sopra presentazioni a tutto schermo (Chrome/Google Slides, PowerPoint, PDF, ecc.) senza uscire dal fullscreen o rubare il focus.

> **Nota per Keynote:** se usi Keynote a tutto schermo e l'overlay non appare sopra le slide, abilita in Keynote *Impostazioni → Presentazione → Consenti a Mission Control, Dashboard e altri di utilizzare lo schermo*.

## Test

```bash
npm test
```
