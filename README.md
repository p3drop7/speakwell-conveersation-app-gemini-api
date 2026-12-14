# Speakwell

A local web app for conversational English practice with voice and optional camera input. The browser connects to Gemini Live using a short-lived token issued by the Node server. The permanent Gemini API key stays in `.env` on the server.

## Requirements

- Node.js 20 or newer
- A Gemini API key with access to the Gemini Live API

## Run locally

1. Add your key to `.env`:

   ```env
   GEMINI_API_KEY=your_key_here
   ```

2. Install dependencies and start both the server and browser app:

   ```bash
   npm install
   npm run dev
   ```

3. Open the Vite URL printed in the terminal (usually `http://localhost:5173`).

The app asks for microphone and camera permissions only when you turn each device on. Use the text box if you prefer not to speak. Camera frames are sampled at about one frame per second while the camera is on. The “Describe this” button asks the teacher to describe the current view and teach related vocabulary.

## Production build

```bash
npm run build
npm start
```

When a built `dist` folder is present, the Node server also serves the app. You can set `GEMINI_LIVE_MODEL` to select another model with Live API support; the default is `gemini-4-live`.

## Notes

- The ephemeral token allows one session to start and expires after 30 minutes. The browser receives only this short-lived token, never `GEMINI_API_KEY`.
- Browser media APIs require a secure context. `localhost` works for local development; deployed sites need HTTPS.
- Microphone input is converted to 16 kHz PCM for Gemini Live, and Gemini’s 24 kHz PCM audio response is played in the browser.
