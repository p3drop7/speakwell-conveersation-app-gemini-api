import 'dotenv/config';
import express from 'express';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, Modality } from '@google/genai';

const app = express();
const port = Number(process.env.PORT ?? 3001);
const model = process.env.GEMINI_LIVE_MODEL ?? 'gemini-4-live';

app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));

app.get('/api/health', (_req, res) => res.json({ ok: true, configured: Boolean(process.env.GEMINI_API_KEY) }));

app.post('/api/live-token', async (_req, res) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    res.status(503).json({ error: 'Add GEMINI_API_KEY to your .env file, then restart the server.' });
    return;
  }

  try {
    const ai = new GoogleGenAI({ apiKey, httpOptions: { apiVersion: 'v1beta' } });
    const expireTime = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    const newSessionExpireTime = new Date(Date.now() + 60 * 1000).toISOString();
    const token = await ai.authTokens.create({
      config: {
        uses: 1,
        expireTime,
        newSessionExpireTime,
        liveConnectConstraints: {
          model,
          config: {
            responseModalities: [Modality.AUDIO],
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            sessionResumption: {},
            systemInstruction: `You are a warm, patient conversational English teacher. Help the learner speak naturally and confidently. Keep your spoken replies concise and at an appropriate level. When the learner makes a mistake, first respond naturally to what they meant, then gently give one useful correction in this format: “A more natural way to say that is …” Briefly explain only when helpful. Do not interrupt their flow with too many corrections. Ask engaging follow-up questions. If you receive camera images, describe what you can see when relevant or when asked. Never claim to see something that is not visible. Speak in English unless the learner asks for clarification in another language.`,
          },
        },
      },
    });
    if (!token.name) throw new Error('Gemini did not return an ephemeral token.');
    res.setHeader('Cache-Control', 'no-store');
    res.json({ token: token.name, model, expiresAt: expireTime });
  } catch (error) {
    console.error('Gemini ephemeral token request failed:', error);
    res.status(502).json({ error: 'Could not create a Gemini Live session. Check the API key and Live API access, then try again.' });
  }
});

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDist = path.resolve(here, '../../dist');
if (existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('*', (_req, res) => res.sendFile(path.join(clientDist, 'index.html')));
}

app.listen(port, () => console.log(`Speakwell server listening at http://localhost:${port}`));
