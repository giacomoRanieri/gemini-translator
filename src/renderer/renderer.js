const shell = document.querySelector('.subtitle-shell');
const statusLabel = document.getElementById('status-label');
const levelFill = document.getElementById('level-fill');
const startBtn = document.getElementById('start-btn');
const stopBtn = document.getElementById('stop-btn');
const closeBtn = document.getElementById('close-btn');
const prevLineEl = document.getElementById('prev-line');
const currLineEl = document.getElementById('curr-line');
const errorBanner = document.getElementById('error-banner');

const PLACEHOLDER_TEXT = 'Premi Avvia e parla: i sottotitoli in inglese appariranno qui.';

let audioContext = null;
let mediaStream = null;
let sourceNode = null;
let workletNode = null;
let isRunning = false;

function setError(message) {
  if (!message) {
    errorBanner.hidden = true;
    errorBanner.textContent = '';
    return;
  }
  errorBanner.textContent = message;
  errorBanner.hidden = false;
}

function setUiStatus(status, detail) {
  shell.dataset.status = status || 'idle';
  const labels = {
    idle: 'Pronto',
    connecting: 'Connessione...',
    listening: 'In ascolto',
    stopping: 'Chiusura...',
    error: 'Errore',
  };
  statusLabel.textContent = detail || labels[status] || 'Pronto';

  const active = status === 'connecting' || status === 'listening';
  const busy = status === 'connecting' || status === 'stopping';
  isRunning = active;
  startBtn.disabled = active || busy;
  stopBtn.disabled = !active;

  if (status === 'idle' || status === 'error') {
    levelFill.style.width = '0%';
  }
}

function renderSubtitles({ previousLine, currentLine }) {
  prevLineEl.textContent = previousLine || '';

  if (currentLine) {
    currLineEl.textContent = currentLine;
    currLineEl.classList.remove('subtitle-placeholder');
  } else if (!previousLine) {
    currLineEl.textContent = PLACEHOLDER_TEXT;
    currLineEl.classList.add('subtitle-placeholder');
  } else {
    currLineEl.textContent = '';
    currLineEl.classList.remove('subtitle-placeholder');
  }
}

async function stopAudioCapture() {
  if (workletNode) {
    workletNode.port.onmessage = null;
    workletNode.disconnect();
    workletNode = null;
  }
  if (sourceNode) {
    sourceNode.disconnect();
    sourceNode = null;
  }
  if (mediaStream) {
    for (const track of mediaStream.getTracks()) {
      track.stop();
    }
    mediaStream = null;
  }
  if (audioContext) {
    try {
      await audioContext.close();
    } catch {
      // Ignore already-closed AudioContext errors.
    }
    audioContext = null;
  }
  levelFill.style.width = '0%';
}

async function startAudioCapture() {
  mediaStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
    video: false,
  });

  if (!isRunning) {
    await stopAudioCapture();
    return;
  }

  audioContext = new AudioContext();
  await audioContext.audioWorklet.addModule(new URL('./audio-worklet.js', import.meta.url));
  if (audioContext.state === 'suspended') {
    await audioContext.resume();
  }

  sourceNode = audioContext.createMediaStreamSource(mediaStream);
  workletNode = new AudioWorkletNode(audioContext, 'pcm-capture-processor');
  workletNode.port.onmessage = (event) => {
    const { pcmBuffer, level } = event.data || {};
    if (!isRunning) {
      return;
    }
    if (typeof level === 'number') {
      const pct = Math.min(100, Math.round(level * 450));
      levelFill.style.width = `${pct}%`;
    }
    if (pcmBuffer && pcmBuffer.byteLength > 0) {
      window.translatorAPI.sendAudioChunk(pcmBuffer);
    }
  };

  sourceNode.connect(workletNode);
}

async function handleStart() {
  setError('');
  startBtn.disabled = true;
  setUiStatus('connecting', 'Connessione...');

  try {
    const res = await window.translatorAPI.start();
    if (!res?.ok) {
      throw new Error(res?.error || 'Impossibile avviare la traduzione');
    }
    await startAudioCapture();
  } catch (err) {
    await stopAudioCapture();
    await window.translatorAPI.stop().catch(() => {});
    setUiStatus('error', 'Errore');
    setError(err?.message || 'Errore microfono o connessione');
  }
}

async function handleStop() {
  stopBtn.disabled = true;
  setUiStatus('stopping', 'Chiusura...');
  await stopAudioCapture();
  await window.translatorAPI.stop();
}

window.translatorAPI.onStatus(({ status, detail }) => {
  setUiStatus(status, detail);
  if (status === 'error' && isRunning) {
    void stopAudioCapture();
  }
});

window.translatorAPI.onSubtitle((state) => {
  renderSubtitles(state);
});

window.translatorAPI.onError((message) => {
  setError(message);
  void stopAudioCapture();
});

startBtn.addEventListener('click', () => {
  void handleStart();
});

stopBtn.addEventListener('click', () => {
  void handleStop();
});

closeBtn.addEventListener('click', () => {
  void stopAudioCapture().finally(() => {
    window.translatorAPI.closeWindow();
  });
});
