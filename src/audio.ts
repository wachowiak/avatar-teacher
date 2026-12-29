// Microphone recording and playback of the teacher's voice.

const STT_RATE = 16000;

let ctx: AudioContext | null = null;

/** Must first be called from a tap, or the browser will not allow sound. */
export function audioContext(): AudioContext {
  ctx ??= new AudioContext();
  if (ctx.state === "suspended") void ctx.resume();
  return ctx;
}

export interface Recording {
  /** Stops recording and returns 16 kHz mono samples. */
  stop(): Promise<Float32Array>;
  cancel(): void;
}

export async function startRecording(): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const recorder = new MediaRecorder(stream);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => chunks.push(e.data);
  recorder.start();
  const release = () => stream.getTracks().forEach((t) => t.stop());

  return {
    cancel() {
      recorder.stop();
      release();
    },
    async stop() {
      await new Promise<void>((resolve) => {
        recorder.onstop = () => resolve();
        recorder.stop();
      });
      release();
      const encoded = await new Blob(chunks, { type: recorder.mimeType }).arrayBuffer();
      if (encoded.byteLength === 0) return new Float32Array(0);
      const decoded = await audioContext().decodeAudioData(encoded);
      const length = Math.max(1, Math.ceil(decoded.duration * STT_RATE));
      const offline = new OfflineAudioContext(1, length, STT_RATE);
      const source = offline.createBufferSource();
      source.buffer = decoded;
      source.connect(offline.destination);
      source.start();
      return (await offline.startRendering()).getChannelData(0);
    },
  };
}

/**
 * Plays WAV audio and reports how wide the mouth should be (0 closed .. 3 wide)
 * from the loudness of the sound at each moment.
 */
export async function playSpeech(base64Wav: string, onMouth: (shape: number) => void): Promise<void> {
  const ac = audioContext();
  const bytes = Uint8Array.from(atob(base64Wav), (c) => c.charCodeAt(0));
  const buffer = await ac.decodeAudioData(bytes.buffer);
  const source = ac.createBufferSource();
  source.buffer = buffer;
  const analyser = ac.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(analyser);
  analyser.connect(ac.destination);

  const data = new Float32Array(analyser.fftSize);
  let frame = 0;
  let last = -1;
  let smooth = 0;
  const tick = () => {
    analyser.getFloatTimeDomainData(data);
    let sum = 0;
    for (const v of data) sum += v * v;
    const rms = Math.sqrt(sum / data.length);
    smooth = smooth * 0.5 + rms * 0.5;
    const shape = smooth < 0.015 ? 0 : smooth < 0.05 ? 1 : smooth < 0.11 ? 2 : 3;
    if (shape !== last) onMouth((last = shape));
    frame = requestAnimationFrame(tick);
  };

  await new Promise<void>((resolve) => {
    source.onended = () => resolve();
    source.start();
    tick();
  });
  cancelAnimationFrame(frame);
  onMouth(0);
}
