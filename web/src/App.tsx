
import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, DragEvent, SyntheticEvent } from 'react'
import './App.css'

const API_URL = `${(import.meta.env.VITE_API_URL ?? 'http://127.0.0.1:8000').replace(/\/$/, '')}/api/convert`
const MAX_FILE_SIZE = 200 * 1024 * 1024

type Mode = 'color' | 'bw'
type AudioMode = 'original' | 'mute' | 'separate'
type CropMode = 'original' | 'auto'
type PresetName = 'balanced' | 'detail' | 'bold' | 'custom'

const presets: {
  id: PresetName
  name: string
  description: string
  columns: number
  fontSize: number
}[] = [
  {
    id: 'balanced',
    name: 'Balanced',
    description: 'A good balance of detail and readability',
    columns: 110,
    fontSize: 10,
  },
  {
    id: 'detail',
    name: 'Fine detail',
    description: 'More characters and finer visual detail',
    columns: 180,
    fontSize: 8,
  },
  {
    id: 'bold',
    name: 'Bold art',
    description: 'Larger characters and a stronger look',
    columns: 75,
    fontSize: 14,
  },
]

function formatBytes(bytes: number) {
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`
  }

  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function formatDuration(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return 'Unknown'

  const minutes = Math.floor(seconds / 60)
  const remainingSeconds = Math.floor(seconds % 60)

  return `${minutes}:${String(remainingSeconds).padStart(2, '0')}`
}

function App() {
  const inputRef = useRef<HTMLInputElement>(null)
  const workspaceRef = useRef<HTMLElement>(null)

  const [file, setFile] = useState<File | null>(null)
  const [inputUrl, setInputUrl] = useState('')
  const [videoInfo, setVideoInfo] = useState({
    width: 0,
    height: 0,
    duration: 0,
  })

  const [mode, setMode] = useState<Mode>('color')
  const [audioMode, setAudioMode] = useState<AudioMode>('original')
  const [cropMode, setCropMode] = useState<CropMode>('original')
  const [columns, setColumns] = useState(110)
  const [fontSize, setFontSize] = useState(10)
  const [background, setBackground] = useState('#000000')
  const [activePreset, setActivePreset] = useState<PresetName>('balanced')

  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [resultUrl, setResultUrl] = useState('')
  const [resultName, setResultName] = useState('')
  const [isVideo, setIsVideo] = useState(false)
  const [dragActive, setDragActive] = useState(false)
  const [serverStatus, setServerStatus] = useState('CHECKING SERVER')

  useEffect(() => {
    fetch(API_URL.replace('/api/convert', '/health'))
      .then((res) => setServerStatus(res.ok ? 'BACKEND READY' : 'BACKEND ERROR'))
      .catch(() => setServerStatus('BACKEND OFFLINE'))
  }, [])

  // Create and clean up the local video preview URL.
  useEffect(() => {
    if (!file) {
      setInputUrl('')
      setVideoInfo({ width: 0, height: 0, duration: 0 })
      return
    }

    const url = URL.createObjectURL(file)
    setInputUrl(url)

    return () => URL.revokeObjectURL(url)
  }, [file])

  // Release generated output URLs when they are replaced or removed.
  useEffect(() => {
    return () => {
      if (resultUrl) URL.revokeObjectURL(resultUrl)
    }
  }, [resultUrl])

  function clearResult() {
    setResultUrl('')
    setResultName('')
    setIsVideo(false)
  }

  function selectFile(selected?: File) {
    if (!selected) return

    const allowed = /\.(mp4|mov|avi|mkv|webm)$/i

    if (!allowed.test(selected.name)) {
      setError('Choose a supported video: MP4, MOV, AVI, MKV or WEBM.')
      return
    }

    if (selected.size > MAX_FILE_SIZE) {
      setError('This video is larger than the 200 MB upload limit.')
      return
    }

    setFile(selected)
    setVideoInfo({ width: 0, height: 0, duration: 0 })
    setError('')
    clearResult()

    if (inputRef.current) {
      inputRef.current.value = ''
    }
  }

  function handleInput(event: ChangeEvent<HTMLInputElement>) {
    selectFile(event.target.files?.[0])
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragActive(false)
    selectFile(event.dataTransfer.files?.[0])
  }

  function handleVideoMetadata(
  event: SyntheticEvent<HTMLVideoElement>,
  ) {
    const video = event.currentTarget

    setVideoInfo({
      width: video.videoWidth,
      height: video.videoHeight,
      duration: video.duration,
    })
  }

  function applyPreset(preset: PresetName) {
    const selected = presets.find((item) => item.id === preset)
    if (!selected) return

    setActivePreset(preset)
    setColumns(selected.columns)
    setFontSize(selected.fontSize)
  }

  function resetSettings() {
    setMode('color')
    setAudioMode('original')
    setCropMode('original')
    setColumns(110)
    setFontSize(10)
    setBackground('#000000')
    setActivePreset('balanced')
    setError('')
  }

  async function convertVideo() {
    if (!file || loading) return

    setLoading(true)
    setError('')
    clearResult()

    const form = new FormData()
    form.append('file', file)
    form.append('mode', mode)
    form.append('columns', String(columns))
    form.append('font_size', String(fontSize))
    form.append('background', background)
    form.append('audio_mode', audioMode)
    form.append('crop_mode', cropMode)

    try {
      const response = await fetch(API_URL, {
        method: 'POST',
        body: form,
      })

      if (!response.ok) {
        let message = `Conversion failed (${response.status})`

        try {
          const data = await response.json()
          if (typeof data.detail === 'string') {
            message = data.detail
          }
        } catch {
          // Use the fallback message if the server response is not JSON.
        }

        throw new Error(message)
      }

      const blob = await response.blob()

      if (!blob.size) {
        throw new Error('The server returned an empty result.')
      }

      const url = URL.createObjectURL(blob)
      const videoResult = blob.type.startsWith('video/')

      setResultUrl(url)
      setResultName(
        audioMode === 'separate'
          ? 'ascii_result.zip'
          : 'ascii_video.mp4',
      )
      setIsVideo(videoResult)

      window.setTimeout(() => {
        document
          .getElementById('result')
          ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }, 100)
    } catch (err) {
      setError(
        err instanceof Error && !(err instanceof TypeError)
          ? err.message
          : 'Cannot reach the server. Check that the backend is running.',
      )
    } finally {
      setLoading(false)
    }
  }

  function downloadResult() {
    if (!resultUrl) return

    const link = document.createElement('a')
    link.href = resultUrl
    link.download = resultName
    document.body.appendChild(link)
    link.click()
    link.remove()
  }

  function scrollToWorkspace() {
    workspaceRef.current?.scrollIntoView({
      behavior: 'smooth',
      block: 'start',
    })
  }

  return (
    <main className="app-shell">
      <div className="ambient ambient-one" aria-hidden="true" />
      <div className="ambient ambient-two" aria-hidden="true" />

      <header className="navbar">
        <a className="brand" href="#top" aria-label="AsciiPixel home">
          <span className="brand-mark">A<span>.</span></span>
          <span className="brand-name">ascii<span>pixel</span></span>
        </a>

        <nav className="nav-links" aria-label="Main navigation">
          <a href="#features">Features</a>
          <a href="#workspace">Studio</a>
          <a href="#how-it-works">How it works</a>
        </nav>

        <button className="nav-cta" onClick={scrollToWorkspace}>
          Open studio <span>↗</span>
        </button>
      </header>

      <section className="hero-section" id="top">
        <div className="hero-copy">
          <div className="eyebrow">
            <span className="eyebrow-dot" />
            A CREATIVE WAY TO SEE VIDEO
          </div>

          <h1>
            Turn motion into
            <span className="gradient-text"> character art.</span>
          </h1>

          <p className="hero-description">
            Transform ordinary videos into expressive ASCII animations.
            Explore colour, texture and character — frame by frame.
          </p>

          <div className="hero-actions">
            <button className="primary-button" onClick={scrollToWorkspace}>
              Start creating <span>↗</span>
            </button>
            <a className="text-link" href="#features">
              Explore the studio <span>↓</span>
            </a>
          </div>

          <div className="hero-proof">
            <span className="proof-item"><i /> Colour and monochrome</span>
            <span className="proof-divider" />
            <span className="proof-item">♫ Audio options</span>
            <span className="proof-divider" />
            <span className="proof-item">Customisable output</span>
          </div>
        </div>

        <div className="hero-art" aria-label="Decorative ASCII artwork">
          <div className="art-orbit orbit-one" />
          <div className="art-orbit orbit-two" />
          <div className="art-glow" />
          <div className="art-window">
            <div className="art-window-top">
              <div className="window-dots"><i /><i /><i /></div>
              <span>FRAME_001.ASCII</span>
              <span className="live-indicator">● LIVE ART</span>
            </div>
            <pre className="ascii-art">
{`        .-=+*#%@@%#*+=-.
     .-*%@@@@@@@@@@@@@@%*-.
   .+%@@@@@@@%##%@@@@@@@@@%+.
  -%@@@@@@#+:.  .:+#@@@@@@@@%-
 :%@@@@@#-.        .-#@@@@@@@%:
 +@@@@@*.            .*@@@@@@@+
 #@@@@@=              =@@@@@@@#
 %@@@@@+              +@@@@@@@%
 #@@@@@%-.          .-%@@@@@@@#
 +@@@@@@@#+-.    .-+#@@@@@@@@@+
 :%@@@@@@@@@%####%@@@@@@@@@@@%:
  -%@@@@@@@@@@@@@@@@@@@@@@@@%-
   .+%@@@@@@@@@@@@@@@@@@@@%+.
     .-*%@@@@@@@@@@@@@@@@*-.
        .-=+*#%@@%#*+=-.`}
            </pre>
            <div className="art-window-bottom">
              <span>GENERATIVE VIDEO</span>
              <span>ASCII / 01</span>
            </div>
          </div>
          <div className="floating-chip chip-top">10K+ possible character cells</div>
          <div className="floating-chip chip-bottom">✦ Make every frame count</div>
        </div>

        <div className="hero-bottom-label">
          <span>01 — CREATE</span>
          <span>SCROLL TO EXPLORE ↓</span>
        </div>
      </section>

      <section className="feature-strip" id="features">
        <div className="feature-intro">
          <span className="section-kicker">THE CREATIVE TOOLKIT</span>
          <h2>More than a video filter.</h2>
          <p>Fine-tune the look, keep the sound, and make the output yours.</p>
        </div>

        <div className="feature-card">
          <span className="feature-icon icon-colour">◉</span>
          <h3>Colour your frames</h3>
          <p>Preserve the original colours or switch to a classic monochrome style.</p>
        </div>

        <div className="feature-card">
          <span className="feature-icon icon-detail">▦</span>
          <h3>Control the detail</h3>
          <p>Adjust character density and font size to shape your final artwork.</p>
        </div>

        <div className="feature-card">
          <span className="feature-icon icon-audio">♫</span>
          <h3>Choose your audio</h3>
          <p>Keep the original sound, mute it, or download audio separately.</p>
        </div>
      </section>

      <section className="studio-section" id="workspace" ref={workspaceRef}>
        <div className="studio-heading">
          <div>
            <span className="section-kicker">02 — YOUR CREATIVE SPACE</span>
            <h2>AsciiPixel <span>Studio</span></h2>
            <p>Upload a video, shape your style, and create something different.</p>
          </div>
          <div className="studio-status">
            <span className="status-pulse" />
            {serverStatus}
          </div>
        </div>

        <div className="studio-layout">
          <div className="studio-main">
            <div className="panel upload-panel">
              <div className="panel-heading">
                <div>
                  <span className="panel-index">01</span>
                  <h3>Your source video</h3>
                </div>
                <span className="panel-note">MP4 · MOV · AVI · MKV · WEBM</span>
              </div>

              <div
                className={`upload-zone ${file ? 'upload-zone-filled' : ''} ${dragActive ? 'drag-active' : ''}`}
                onDragOver={(event) => {
                  event.preventDefault()
                  setDragActive(true)
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={handleDrop}
                onClick={() => inputRef.current?.click()}
                role="button"
                tabIndex={0}
                aria-label="Choose or drop a video file"
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    inputRef.current?.click()
                  }
                }}
              >
                <input
                  ref={inputRef}
                  type="file"
                  accept=".mp4,.mov,.avi,.mkv,.webm,video/*"
                  hidden
                  onChange={handleInput}
                />

                {file ? (
                  <div className="selected-file">
                    <div className="file-symbol">▶</div>
                    <div className="selected-file-info">
                      <strong title={file.name}>{file.name}</strong>
                      <span>{formatBytes(file.size)} · Video selected</span>
                    </div>
                    <span className="change-file">Change video ↗</span>
                  </div>
                ) : (
                  <div className="upload-empty">
                    <div className="upload-symbol">
                      <span>↑</span>
                    </div>
                    <h4>Drop your video into the studio</h4>
                    <p>or <span>browse files</span> from your device</p>
                    <small>Maximum file size: 200 MB</small>
                  </div>
                )}
              </div>

              {file && inputUrl && (
                <div className="source-preview">
                  <div className="preview-heading">
                    <span>ORIGINAL PREVIEW</span>
                    <span>INPUT</span>
                  </div>
                  <video
                    className="preview-video"
                    src={inputUrl}
                    controls
                    playsInline
                    preload="metadata"
                    onLoadedMetadata={handleVideoMetadata}
                  />
                  <div className="video-meta">
                    <div>
                      <span>RESOLUTION</span>
                      <strong>
                        {videoInfo.width && videoInfo.height
                          ? `${videoInfo.width} × ${videoInfo.height}`
                          : 'Loading…'}
                      </strong>
                    </div>
                    <div>
                      <span>DURATION</span>
                      <strong>{formatDuration(videoInfo.duration)}</strong>
                    </div>
                    <div>
                      <span>FILE SIZE</span>
                      <strong>{formatBytes(file.size)}</strong>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="panel settings-panel">
              <div className="panel-heading">
                <div>
                  <span className="panel-index">02</span>
                  <h3>Shape your artwork</h3>
                </div>
                <button className="reset-button" onClick={resetSettings}>
                  ↺ Reset
                </button>
              </div>

              <div className="setting-block">
                <div className="setting-title-row">
                  <label>Start with a preset</label>
                  <span className="setting-hint">QUICK STYLE</span>
                </div>
                <div className="preset-grid">
                  {presets.map((preset) => (
                    <button
                      key={preset.id}
                      className={`preset-card ${activePreset === preset.id ? 'is-active' : ''}`}
                      onClick={() => applyPreset(preset.id)}
                      aria-pressed={activePreset === preset.id}
                    >
                      <span className={`preset-art preset-${preset.id}`}>
                        {preset.id === 'detail' ? '@%#*+=-.' : preset.id === 'bold' ? '█▓▒░' : 'A#%@'}
                      </span>
                      <strong>{preset.name}</strong>
                      <small>{preset.description}</small>
                    </button>
                  ))}
                </div>
              </div>

              <div className="setting-block">
                <div className="setting-title-row">
                  <label>Visual treatment</label>
                  <span className="setting-hint">OUTPUT STYLE</span>
                </div>
                <div className="style-grid">
                  <button
                    className={`style-card ${mode === 'color' ? 'is-active' : ''}`}
                    onClick={() => setMode('color')}
                    aria-pressed={mode === 'color'}
                  >
                    <span className="style-preview colour-preview">A#%@</span>
                    <span>
                      <strong>Full colour</strong>
                      <small>Original RGB tones</small>
                    </span>
                    <i className="selection-mark" />
                  </button>

                  <button
                    className={`style-card ${mode === 'bw' ? 'is-active' : ''}`}
                    onClick={() => setMode('bw')}
                    aria-pressed={mode === 'bw'}
                  >
                    <span className="style-preview mono-preview">A#%@</span>
                    <span>
                      <strong>Black & white</strong>
                      <small>Classic monochrome</small>
                    </span>
                    <i className="selection-mark" />
                  </button>
                </div>
              </div>

              <div className="setting-block">
                <div className="setting-title-row">
                  <label>Character density</label>
                  <strong className="value-display">{columns} columns</strong>
                </div>
                <input
                  className="range-input"
                  type="range"
                  min="10"
                  max="400"
                  step="1"
                  value={columns}
                  onChange={(event) => {
                    setColumns(Number(event.target.value))
                    setActivePreset('custom')
                  }}
                  aria-label="Character width"
                />
                <div className="range-caption">
                  <span>Less detail</span>
                  <span>More detail</span>
                </div>
                <p className="setting-description">
                  Higher values create more character columns and finer detail.
                </p>
              </div>

              <div className="setting-block">
                <div className="setting-title-row">
                  <label>Character size</label>
                  <strong className="value-display">{fontSize}px</strong>
                </div>
                <input
                  className="range-input"
                  type="range"
                  min="5"
                  max="32"
                  step="1"
                  value={fontSize}
                  onChange={(event) => {
                    setFontSize(Number(event.target.value))
                    setActivePreset('custom')
                  }}
                  aria-label="Font size"
                />
                <div className="range-caption">
                  <span>Smaller characters</span>
                  <span>Larger characters</span>
                </div>
              </div>

              <div className="setting-block background-row">
                <div>
                  <label htmlFor="background-colour">Canvas background</label>
                  <p className="setting-description">
                    Choose the background behind your ASCII characters.
                  </p>
                </div>
                <label className="colour-control" htmlFor="background-colour">
                  <input
                    id="background-colour"
                    type="color"
                    value={background}
                    onChange={(event) => setBackground(event.target.value)}
                  />
                  <span>{background.toUpperCase()}</span>
                </label>
              </div>

              <div className="setting-block">
                <div className="setting-title-row">
                  <label>Frame crop</label>
                  <span className="setting-hint">FRAMING</span>
                </div>
                <div className="option-list">
                  <button
                    className={`option-row ${cropMode === 'original' ? 'is-active' : ''}`}
                    onClick={() => setCropMode('original')}
                    aria-pressed={cropMode === 'original'}
                  >
                    <span className="option-icon">▣</span>
                    <span className="option-copy">
                      <strong>Original frame</strong>
                      <small>Keep the complete source frame.</small>
                    </span>
                    <i className="radio-mark" />
                  </button>
                  <button
                    className={`option-row ${cropMode === 'auto' ? 'is-active' : ''}`}
                    onClick={() => setCropMode('auto')}
                    aria-pressed={cropMode === 'auto'}
                  >
                    <span className="option-icon">✂</span>
                    <span className="option-copy">
                      <strong>Auto crop black bars</strong>
                      <small>Automatically detect and remove horizontal black bars.</small>
                    </span>
                    <i className="radio-mark" />
                  </button>
                </div>
              </div>

              <div className="setting-block">
                <div className="setting-title-row">
                  <label>Audio output</label>
                  <span className="setting-hint">SOUND OPTIONS</span>
                </div>
                <div className="audio-grid">
                  <button
                    className={`audio-option ${audioMode === 'original' ? 'is-active' : ''}`}
                    onClick={() => setAudioMode('original')}
                    aria-pressed={audioMode === 'original'}
                  >
                    <span className="audio-icon">♫</span>
                    <strong>Original</strong>
                    <small>Keep sound</small>
                  </button>
                  <button
                    className={`audio-option ${audioMode === 'mute' ? 'is-active' : ''}`}
                    onClick={() => setAudioMode('mute')}
                    aria-pressed={audioMode === 'mute'}
                  >
                    <span className="audio-icon">◖</span>
                    <strong>Mute</strong>
                    <small>No sound</small>
                  </button>
                  <button
                    className={`audio-option ${audioMode === 'separate' ? 'is-active' : ''}`}
                    onClick={() => setAudioMode('separate')}
                    aria-pressed={audioMode === 'separate'}
                  >
                    <span className="audio-icon">♫+</span>
                    <strong>Separate</strong>
                    <small>Audio in ZIP</small>
                  </button>
                </div>
              </div>
            </div>

            {error && (
              <div className="error-banner" role="alert">
                <span className="error-symbol">!</span>
                <div>
                  <strong>Something needs attention</strong>
                  <p>{error}</p>
                </div>
                <button onClick={() => setError('')} aria-label="Dismiss error">×</button>
              </div>
            )}

            <button
              className="generate-button"
              disabled={!file || loading}
              onClick={convertVideo}
            >
              {loading ? (
                <>
                  <span className="spinner" />
                  Creating your ASCII video…
                </>
              ) : (
                <>
                  <span>✦</span>
                  Generate ASCII video
                  <span className="generate-arrow">↗</span>
                </>
              )}
            </button>

            <div className="processing-note">
              <span>◈</span>
              <p>
                Your video is uploaded to the configured backend for conversion. Keep this tab open until the result is ready.
              </p>
            </div>
          </div>

          <aside className="studio-sidebar">
            <div className="sidebar-card">
              <span className="section-kicker">YOUR SETTINGS</span>
              <h3>Creation summary</h3>

              <div className="summary-line">
                <span>Visual style</span>
                <strong>{mode === 'color' ? 'Full colour' : 'Black & white'}</strong>
              </div>
              <div className="summary-line">
                <span>Character width</span>
                <strong>{columns} columns</strong>
              </div>
              <div className="summary-line">
                <span>Character size</span>
                <strong>{fontSize}px</strong>
              </div>
              <div className="summary-line">
                <span>Crop</span>
                <strong>{cropMode === 'auto' ? 'Auto crop' : 'Original'}</strong>
              </div>
              <div className="summary-line">
                <span>Audio</span>
                <strong>
                  {audioMode === 'original'
                    ? 'Original'
                    : audioMode === 'mute'
                      ? 'Muted'
                      : 'Separate'}
                </strong>
              </div>

              <div className="summary-background">
                <span>Background</span>
                <span className="background-swatch" style={{ backgroundColor: background }} />
                <strong>{background.toUpperCase()}</strong>
              </div>
            </div>

            <div className="sidebar-card tips-card">
              <span className="tip-star">✦</span>
              <h3>A little creative tip</h3>
              <p>
                Try a higher character density for detailed footage. For
                bold, graphic visuals, experiment with larger characters.
              </p>
            </div>

            <div className="sidebar-card format-card">
              <span className="section-kicker">SUPPORTED INPUT</span>
              <div className="format-tags">
                <span>MP4</span>
                <span>MOV</span>
                <span>AVI</span>
                <span>MKV</span>
                <span>WEBM</span>
              </div>
              <p>Maximum upload size: 200 MB</p>
            </div>
          </aside>
        </div>
      </section>

      {resultUrl && (
        <section className="result-section" id="result">
          <div className="result-heading">
            <div>
              <span className="section-kicker">03 — YOUR CREATION</span>
              <h2>Made of <span>characters.</span></h2>
              <p>Your conversion is ready to preview and download.</p>
            </div>
            <span className="ready-pill"><i /> READY</span>
          </div>

          {isVideo ? (
            <div className="comparison-grid">
              {inputUrl && (
                <div className="comparison-panel">
                  <div className="comparison-label">
                    <span>ORIGINAL VIDEO</span>
                    <span>INPUT</span>
                  </div>
                  <video
                    src={inputUrl}
                    controls
                    playsInline
                    className="comparison-video"
                  />
                </div>
              )}
              <div className="comparison-panel output-panel">
                <div className="comparison-label">
                  <span>ASCII CREATION</span>
                  <span>OUTPUT</span>
                </div>
                <video
                  src={resultUrl}
                  controls
                  playsInline
                  className="comparison-video"
                />
              </div>
            </div>
          ) : (
            <div className="zip-ready">
              <div className="zip-icon">▣</div>
              <div>
                <h3>Your video and audio package is ready</h3>
                <p>The ZIP contains your ASCII video and separate audio file.</p>
              </div>
            </div>
          )}

          <div className="result-actions">
            <button className="download-button" onClick={downloadResult}>
              ↓ Download {resultName}
            </button>
            <button
              className="secondary-button"
              onClick={scrollToWorkspace}
            >
              Make another <span>↗</span>
            </button>
          </div>
        </section>
      )}

      <section className="how-section" id="how-it-works">
        <div className="how-heading">
          <span className="section-kicker">SIMPLE BY DESIGN</span>
          <h2>Three steps. One new perspective.</h2>
        </div>
        <div className="how-grid">
          <div className="how-card">
            <span>01</span>
            <h3>Bring your video</h3>
            <p>Upload a supported video from your device.</p>
          </div>
          <div className="how-card">
            <span>02</span>
            <h3>Make it yours</h3>
            <p>Choose a visual style, tune the details and set your audio.</p>
          </div>
          <div className="how-card">
            <span>03</span>
            <h3>Create and export</h3>
            <p>Generate your ASCII video, preview it and download the result.</p>
          </div>
        </div>
      </section>

      <footer className="footer">
        <a className="brand footer-brand" href="#top">
          <span className="brand-mark">A<span>.</span></span>
          <span className="brand-name">ascii<span>pixel</span></span>
        </a>
        <p>Ordinary frames. Unusual art.</p>
        <span className="copyright">© 2026 AsciiPixel</span>
      </footer>
    </main>
  )
}

export default App
