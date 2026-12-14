import { useCallback, useEffect, useRef, useState } from 'react';
import { GoogleGenAI, Modality } from '@google/genai';
import { AudioLines, Camera, CameraOff, Check, ChevronDown, CircleHelp, Headphones, Mic, MicOff, Send, Sparkles, Volume2, VolumeX, X } from 'lucide-react';

type Phase = 'idle' | 'connecting' | 'ready' | 'listening' | 'thinking' | 'speaking' | 'error';
type Line = { id: number; role: 'learner' | 'teacher'; text: string; time: string };

const phaseCopy: Record<Phase, string> = {
  idle: 'Ready when you are', connecting: 'Connecting to your teacher…', ready: 'Your teacher is ready',
  listening: 'Listening to you', thinking: 'Thinking of a helpful reply', speaking: 'Your teacher is speaking', error: 'Connection needs attention',
};

function pcmToBase64(input: Float32Array, inputRate: number) {
  const ratio = inputRate / 16000;
  const length = Math.floor(input.length / ratio);
  const pcm = new Int16Array(length);
  for (let i = 0; i < length; i++) {
    const sample = input[Math.floor(i * ratio)] ?? 0;
    pcm[i] = Math.max(-1, Math.min(1, sample)) * 32767;
  }
  const bytes = new Uint8Array(pcm.buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function decodePcm(data: string) {
  const raw = atob(data);
  const samples = new Int16Array(raw.length / 2);
  for (let i = 0; i < samples.length; i++) samples[i] = (raw.charCodeAt(i * 2) | (raw.charCodeAt(i * 2 + 1) << 8)) << 16 >> 16;
  return samples;
}

export default function App() {
  const [phase, setPhase] = useState<Phase>('idle');
  const [micOn, setMicOn] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);
  const [transcript, setTranscript] = useState<Line[]>([]);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [muted, setMuted] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [showHelp, setShowHelp] = useState(false);
  const [setupNote, setSetupNote] = useState('');
  const sessionRef = useRef<any>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const camStreamRef = useRef<MediaStream | null>(null);
  const micContextRef = useRef<AudioContext | null>(null);
  const playbackContextRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const micOnRef = useRef(false);
  const mutedRef = useRef(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const frameTimerRef = useRef<number | null>(null);
  const nextPlayTimeRef = useRef(0);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const idRef = useRef(0);

  const appendLine = useCallback((role: Line['role'], text: string) => {
    const clean = text.trim();
    if (!clean) return;
    setTranscript((items) => {
      const last = items[items.length - 1];
      if (last?.role === role && last.text === clean) return items;
      return [...items, { id: ++idRef.current, role, text: clean, time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }];
    });
  }, []);

  const stopCamera = useCallback(() => {
    if (frameTimerRef.current) window.clearInterval(frameTimerRef.current);
    frameTimerRef.current = null;
    camStreamRef.current?.getTracks().forEach((track) => track.stop());
    camStreamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraOn(false);
  }, []);

  const stopMic = useCallback(() => {
    processorRef.current?.disconnect();
    sourceRef.current?.disconnect();
    processorRef.current = null;
    sourceRef.current = null;
    micStreamRef.current?.getTracks().forEach((track) => track.stop());
    micStreamRef.current = null;
    void micContextRef.current?.close();
    micContextRef.current = null;
    micOnRef.current = false;
    setMicOn(false);
  }, []);

  const closeSession = useCallback(() => {
    stopMic(); stopCamera();
    sessionRef.current?.close(); sessionRef.current = null;
    void playbackContextRef.current?.close(); playbackContextRef.current = null;
    setPhase('idle');
  }, [stopCamera, stopMic]);

  useEffect(() => {
    const timer = window.setInterval(() => { if (phase !== 'idle' && phase !== 'error') setElapsed((n) => n + 1); }, 1000);
    return () => window.clearInterval(timer);
  }, [phase]);

  useEffect(() => {
    transcriptRef.current?.scrollTo({ top: transcriptRef.current.scrollHeight, behavior: 'smooth' });
  }, [transcript]);

  useEffect(() => () => {
    stopMic(); stopCamera(); sessionRef.current?.close();
    void playbackContextRef.current?.close();
  }, [stopCamera, stopMic]);

  const ensureSession = useCallback(async () => {
    if (sessionRef.current) return sessionRef.current;
    setPhase('connecting'); setError(''); setSetupNote('');
    try {
      const response = await fetch('/api/live-token', { method: 'POST' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? 'Could not start a Live session.');
      const ai = new GoogleGenAI({ apiKey: data.token, httpOptions: { apiVersion: 'v1beta' } });
      const session = await ai.live.connect({
        model: data.model,
        config: {
          responseModalities: [Modality.AUDIO],
          inputAudioTranscription: {}, outputAudioTranscription: {}, sessionResumption: {},
          systemInstruction: `You are a warm, patient conversational English teacher. Help the learner speak naturally and confidently. Keep your spoken replies concise and at an appropriate level. When the learner makes a mistake, first respond naturally to what they meant, then gently give one useful correction in this format: “A more natural way to say that is …” Briefly explain only when helpful. Do not interrupt their flow with too many corrections. Ask engaging follow-up questions. If you receive camera images, describe what you can see when relevant or when asked. Never claim to see something that is not visible. Speak in English unless the learner asks for clarification in another language.`,
        },
        callbacks: {
          onopen: () => { setPhase('ready'); },
          onmessage: (message: any) => {
            const content = message.serverContent;
            if (!content) return;
            if (content.inputTranscription?.text) { appendLine('learner', content.inputTranscription.text); setPhase('thinking'); }
            if (content.outputTranscription?.text) { appendLine('teacher', content.outputTranscription.text); }
            const parts = content.modelTurn?.parts ?? [];
            for (const part of parts) {
              if (!part.inlineData?.data) continue;
              setPhase('speaking');
              if (mutedRef.current) continue;
              const context = playbackContextRef.current ?? new AudioContext({ sampleRate: 24000 });
              playbackContextRef.current = context;
              const samples = decodePcm(part.inlineData.data);
              const floats = new Float32Array(samples.length);
              for (let i = 0; i < samples.length; i++) floats[i] = samples[i] / 32768;
              const buffer = context.createBuffer(1, floats.length, 24000);
              buffer.copyToChannel(floats, 0);
              const source = context.createBufferSource(); source.buffer = buffer; source.connect(context.destination);
              const startAt = Math.max(context.currentTime + 0.02, nextPlayTimeRef.current);
              source.start(startAt); nextPlayTimeRef.current = startAt + buffer.duration;
            }
            if (content.turnComplete) setPhase(micOnRef.current ? 'listening' : 'ready');
            if (content.interrupted) { nextPlayTimeRef.current = 0; setPhase(micOnRef.current ? 'listening' : 'ready'); }
          },
          onerror: (event: any) => { setError(event?.message ?? 'The Live connection encountered an error.'); setPhase('error'); },
          onclose: () => { sessionRef.current = null; stopMic(); setPhase('idle'); },
        },
      });
      sessionRef.current = session;
      playbackContextRef.current = playbackContextRef.current ?? new AudioContext({ sampleRate: 24000 });
      await playbackContextRef.current.resume();
      setPhase('ready');
      if (!transcript.length) session.sendRealtimeInput({ text: 'Greet me as my English teacher and ask me a simple question to start our conversation.' });
      return session;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Something went wrong while connecting.';
      setError(message); setPhase('error'); throw cause;
    }
  }, [appendLine, stopMic, transcript.length]);

  const toggleMic = async () => {
    if (micOn) { stopMic(); setPhase('ready'); return; }
    try {
      await ensureSession();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      micStreamRef.current = stream;
      const context = new AudioContext(); micContextRef.current = context; await context.resume();
      const source = context.createMediaStreamSource(stream); sourceRef.current = source;
      const processor = context.createScriptProcessor(4096, 1, 1); processorRef.current = processor;
      processor.onaudioprocess = (event) => {
        if (sessionRef.current && phase !== 'error') {
          sessionRef.current.sendRealtimeInput({ audio: { data: pcmToBase64(event.inputBuffer.getChannelData(0), context.sampleRate), mimeType: 'audio/pcm;rate=16000' } });
        }
      };
      const silentMonitor = context.createGain();
      silentMonitor.gain.value = 0;
      source.connect(processor); processor.connect(silentMonitor); silentMonitor.connect(context.destination);
      micOnRef.current = true; setMicOn(true); setPhase('listening');
    } catch (cause) {
      if (!(cause instanceof Error && cause.message === error)) setError(cause instanceof Error ? cause.message : 'Microphone access was not available.');
      setPhase('error');
    }
  };

  const toggleCamera = async () => {
    if (cameraOn) { stopCamera(); return; }
    try {
      await ensureSession();
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
      camStreamRef.current = stream;
      if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play(); }
      setCameraOn(true); setSetupNote('Camera frames are shared with your teacher while the camera is on.');
      frameTimerRef.current = window.setInterval(() => {
        const video = videoRef.current;
        if (!video || !sessionRef.current || video.readyState < 2) return;
        const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = Math.round(640 * video.videoHeight / video.videoWidth);
        canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
        const data = canvas.toDataURL('image/jpeg', 0.72).split(',')[1];
        sessionRef.current.sendRealtimeInput({ video: { data, mimeType: 'image/jpeg' } });
      }, 1100);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Camera access was not available.'); setPhase('error'); }
  };

  const askTeacher = async () => {
    const text = draft.trim(); if (!text) return;
    try { const session = await ensureSession(); appendLine('learner', text); session.sendRealtimeInput({ text }); setDraft(''); setPhase('thinking'); }
    catch { /* the connection message is shown in the status panel */ }
  };

  const describeScene = async () => {
    if (!cameraOn) return;
    const video = videoRef.current; if (!video || video.readyState < 2) return;
    const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = Math.round(640 * video.videoHeight / video.videoWidth);
    canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL('image/jpeg', 0.8).split(',')[1];
    try { const session = await ensureSession(); session.sendRealtimeInput({ video: { data, mimeType: 'image/jpeg' } }); session.sendRealtimeInput({ text: 'Please describe what you can see in the camera image. Teach me a few useful English words for describing it.' }); setPhase('thinking'); }
    catch { /* connection status handles errors */ }
  };

  const endSession = () => { closeSession(); setElapsed(0); };
  const elapsedLabel = `${Math.floor(elapsed / 60).toString().padStart(2, '0')}:${(elapsed % 60).toString().padStart(2, '0')}`;

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="#home" aria-label="Speakwell home"><span className="brand-mark"><AudioLines size={19} /></span><span>speakwell<span className="brand-dot">.</span></span></a>
        <div className="topbar-center"><span className="online-dot" /> LIVE ENGLISH PRACTICE</div>
        <button className="help-button" onClick={() => setShowHelp((v) => !v)} aria-label="Help"><CircleHelp size={20} /></button>
      </header>

      <div className="page-content">
        <section className="welcome-row">
          <div><div className="eyebrow">A LITTLE PRACTICE GOES A LONG WAY</div><h1>English, out loud<span>.</span></h1><p className="subheading">A friendly space to find your words, one conversation at a time.</p></div>
          <div className="session-chip"><span className={`chip-dot ${phase === 'listening' ? 'pulse' : ''}`} /> {phase === 'idle' ? 'NEW SESSION' : `SESSION · ${elapsedLabel}`}</div>
        </section>

        {showHelp && <div className="help-banner"><span>Speak naturally. I’ll listen, reply with voice, and share gentle corrections in the transcript. Turn on your camera whenever you’d like to talk about what you see.</span><button onClick={() => setShowHelp(false)} aria-label="Close help"><X size={15} /></button></div>}
        {error && <div className="error-banner"><span>{error}</span><button onClick={() => setError('')} aria-label="Dismiss error"><X size={16} /></button></div>}

        <section className="practice-grid">
          <div className="stage-column">
            <div className={`stage-card ${cameraOn ? 'camera-active' : ''}`}>
              <video ref={videoRef} className="camera-preview" muted playsInline />
              {!cameraOn && <div className="stage-empty"><div className="teacher-orb"><div className="orb-glow" /><div className="teacher-face"><span className="eye eye-left" /><span className="eye eye-right" /><span className="smile" /></div><div className="teacher-blush blush-left" /><div className="teacher-blush blush-right" /><Sparkles className="sparkle sparkle-one" size={17} /><Sparkles className="sparkle sparkle-two" size={12} /></div><div className="teacher-name">Mia <span className="teacher-tag">YOUR ENGLISH COACH</span></div><div className={`listening-wave ${phase === 'speaking' ? 'is-speaking' : phase === 'listening' ? 'is-listening' : ''}`}><i /><i /><i /><i /><i /><i /><i /><i /><i /></div><div className="stage-status"><span className={`status-led ${phase}`} />{phaseCopy[phase]}</div></div>}
              {cameraOn && <div className="cam-overlay"><span className="cam-live"><span /> CAMERA ON</span><button className="describe-button" onClick={describeScene}><Sparkles size={14} /> Describe this</button></div>}
              {!cameraOn && <div className="stage-corner-label"><span className="corner-icon"><Headphones size={14} /></span> VOICE SESSION <span className="corner-sep">·</span> AUDIO + VIDEO READY</div>}
            </div>

            <div className="control-card">
              <div className="control-top"><span className="control-title">YOUR CONTROLS</span><span className="secure-label"><span /> PRIVATE SESSION</span></div>
              <div className="controls-row">
                <button className={`control-button ${micOn ? 'active' : ''}`} onClick={toggleMic}><span className="control-icon">{micOn ? <Mic size={19} /> : <MicOff size={19} />}</span><span className="control-copy"><b>{micOn ? 'Microphone on' : 'Turn on mic'}</b><small>{micOn ? 'Your teacher can hear you' : 'Start speaking anytime'}</small></span><span className={`toggle ${micOn ? 'on' : ''}`} /></button>
                <button className={`control-button ${cameraOn ? 'active' : ''}`} onClick={toggleCamera}><span className="control-icon camera-icon">{cameraOn ? <Camera size={19} /> : <CameraOff size={19} />}</span><span className="control-copy"><b>{cameraOn ? 'Camera on' : 'Turn on camera'}</b><small>{cameraOn ? 'Sharing a live view' : 'Show Mia what you see'}</small></span><span className={`toggle ${cameraOn ? 'on' : ''}`} /></button>
              </div>
              <div className="control-bottom"><span className="device-note"><span className="green-tick"><Check size={11} /></span> Your media stays in this live session</span><div className="session-actions"><button className="sound-button" onClick={() => setMuted((v) => { mutedRef.current = !v; return !v; })} aria-label={muted ? 'Unmute teacher' : 'Mute teacher'}>{muted ? <VolumeX size={16} /> : <Volume2 size={16} />}<span>{muted ? 'Muted' : 'Sound on'}</span></button><button className="end-button" onClick={endSession} disabled={phase === 'idle'}><span /> End session</button></div></div>
            </div>
          </div>

          <aside className="transcript-card">
            <div className="transcript-head"><div><div className="transcript-title"><span className="transcript-icon"><AudioLines size={16} /></span> Conversation</div><div className="transcript-subtitle">Your words, as they happen</div></div><button className="more-button" aria-label="Transcript options"><ChevronDown size={17} /></button></div>
            <div className="transcript-body" ref={transcriptRef}>
              {transcript.length === 0 ? <div className="transcript-empty"><div className="empty-illustration"><div className="bubble bubble-a">Hello!</div><div className="bubble bubble-b"><span /><span /><span /></div><Sparkles size={15} /></div><div className="empty-title">Your conversation starts here</div><p>Turn on your mic to say hello, or type a message below to begin.</p><div className="empty-tip"><Sparkles size={13} /><span>Gentle corrections appear right in the conversation</span></div></div> : <div className="message-list">{transcript.map((line) => <div className={`message ${line.role}`} key={line.id}><div className="message-avatar">{line.role === 'learner' ? 'Y' : <Sparkles size={14} />}</div><div className="message-content"><div className="message-meta">{line.role === 'learner' ? 'YOU' : 'MIA · YOUR COACH'}<time>{line.time}</time></div><div className="message-text">{line.text}</div></div></div>)}</div>}
              {phase === 'thinking' && <div className="typing-indicator"><span /><span /><span /> Mia is thinking…</div>}
            </div>
            <div className="composer"><div className="composer-label">OR TYPE A MESSAGE</div><div className="composer-input"><input value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void askTeacher(); } }} placeholder="Type something to say…" aria-label="Type a message" /><button onClick={() => void askTeacher()} disabled={!draft.trim()} aria-label="Send message"><Send size={16} /></button></div><div className="composer-hint"><span>↵</span> to send <span className="hint-separator">·</span> English is always a work in progress</div></div>
          </aside>
        </section>

        <footer className="footer"><span>Made for the joy of being understood.</span><span className="footer-right"><span className="footer-lock">⌑</span> Your API key stays on your server <span className="footer-divider">·</span> <a href="https://ai.google.dev/gemini-api/docs/live-api/ephemeral-tokens" target="_blank" rel="noreferrer">Powered by Gemini Live</a></span></footer>
      </div>
      <div className={`mic-floating ${micOn ? 'visible' : ''}`}><div className="mic-float-icon"><Mic size={18} /></div><div><b>Listening</b><span>Go ahead, I’m here</span></div><div className="float-wave"><i /><i /><i /><i /><i /></div></div>
      {setupNote && cameraOn && <div className="toast"><Camera size={14} />{setupNote}</div>}
    </main>
  );
}
