import {
  ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input,
  Mp4OutputFormat, Output, VideoSampleSink,
} from 'mediabunny'
import type { VideoSample } from 'mediabunny'
import { zipSync } from 'fflate'

const CHARS = ' .:-=+*#%@'
const MAX_SECONDS = 60

export type Settings = {
  mode: 'color' | 'bw'
  columns: number
  fontSize: number
  background: string
  audioMode: 'original' | 'mute' | 'separate'
  cropMode: 'original' | 'auto'
}

function context(width: number, height: number) {
  const ctx = new OffscreenCanvas(width, height).getContext('2d', {
    willReadFrequently: true,
  })
  if (!ctx) throw new Error('This browser cannot draw video frames.')
  return ctx
}

// Draw each character once, then reuse its shape for every cell.
function makeGlyphs(fontSize: number) {
  const font = `${fontSize}px "DejaVu Sans Mono", "DM Mono", monospace`
  const probe = context(1, 1)
  probe.font = font
  const width = Math.max(1, Math.round(probe.measureText('M').width))
  const height = Math.round(fontSize * 1.17)

  const masks = [...CHARS].map((char) => {
    const ctx = context(width, height)
    ctx.font = font
    ctx.textBaseline = 'top'
    ctx.fillStyle = '#fff'
    ctx.fillText(char, 0, 0)
    const { data } = ctx.getImageData(0, 0, width, height)
    return Uint8Array.from({ length: width * height }, (_, i) => data[i * 4 + 3])
  })

  const density = masks.map((mask) => mask.reduce((a, b) => a + b, 0))
  const max = Math.max(...density, 1)
  const lookup = Uint8Array.from({ length: 256 }, (_, level) => {
    const target = Math.pow(level / 255, 0.9)
    const gaps = density.map((d) => Math.abs(d / max - target))
    return gaps.indexOf(Math.min(...gaps))
  })
  return { width, height, masks, lookup }
}

// Look at a few frames to find black bars at the top and bottom.
async function findCrop(sink: VideoSampleSink, duration: number) {
  const view = context(64, 200)
  let top = 200
  let bottom = 0
  for (let i = 0; i < 8; i++) {
    const sample = await sink.getSample((duration * i) / 8)
    if (!sample) continue
    sample.draw(view, 0, 0, 64, 200)
    sample.close()
    const { data } = view.getImageData(0, 0, 64, 200)
    for (let y = 0; y < 200; y++) {
      for (let x = 0; x < 64; x++) {
        const p = (y * 64 + x) * 4
        if (Math.max(data[p], data[p + 1], data[p + 2]) > 24) {
          top = Math.min(top, y)
          bottom = Math.max(bottom, y + 1)
          break
        }
      }
    }
  }
  return bottom - top < 70 ? [0, 1] : [top / 200, bottom / 200]
}

export async function convertInBrowser(
  file: File,
  settings: Settings,
  onProgress: (percent: number) => void,
): Promise<Blob> {
  if (!('VideoEncoder' in window)) {
    throw new Error('Your browser is too old. Try the latest Chrome or Edge.')
  }
  const open = () =>
    new Input({ formats: ALL_FORMATS, source: new BlobSource(file) })
  const input = open()
  const track = await input.getPrimaryVideoTrack()
  if (!track) throw new Error('No video was found in this file.')
  const duration = await input.computeDuration()
  if (duration > MAX_SECONDS + 0.5) {
    throw new Error(`Please use a video of ${MAX_SECONDS} seconds or less.`)
  }
  const hasAudio = Boolean(await input.getPrimaryAudioTrack())
  if (settings.audioMode === 'separate' && !hasAudio) {
    throw new Error('This video has no audio.')
  }

  const sink = new VideoSampleSink(track)
  const first = await sink.getSample(await track.getFirstTimestamp())
  if (!first) throw new Error('This video cannot be read by your browser.')
  const sourceWidth = first.displayWidth
  const sourceHeight = first.displayHeight
  first.close()

  const [from, to] = settings.cropMode === 'auto'
    ? await findCrop(sink, duration)
    : [0, 1]
  const cropTop = Math.floor(sourceHeight * from)
  const cropHeight = Math.max(2, Math.floor(sourceHeight * (to - from)))

  await document.fonts.load(`${settings.fontSize}px "DM Mono"`)
  const glyphs = makeGlyphs(settings.fontSize)
  const columns = settings.columns
  const rows = Math.max(1, Math.round(
    (columns * cropHeight * glyphs.width) / (sourceWidth * glyphs.height),
  ))
  // H.264 needs even sizes.
  const width = columns * glyphs.width + ((columns * glyphs.width) % 2)
  const height = rows * glyphs.height + ((rows * glyphs.height) % 2)
  if (width * height > 3840 * 2160) {
    throw new Error('Output is too large. Lower the columns or font size.')
  }

  const bg = [1, 3, 5].map((i) => parseInt(settings.background.slice(i, i + 2), 16))
  const light = 0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2] > 140
  const small = context(columns, rows)
  const output = context(width, height)
  const image = output.createImageData(width, height)
  for (let i = 0; i < image.data.length; i += 4) image.data.set([...bg, 255], i)

  const render = (sample: VideoSample) => {
    sample.draw(small, 0, cropTop, sourceWidth, cropHeight, 0, 0, columns, rows)
    const pixels = small.getImageData(0, 0, columns, rows).data
    const out = image.data
    for (let cell = 0; cell < columns * rows; cell++) {
      const r = pixels[cell * 4]
      const g = pixels[cell * 4 + 1]
      const b = pixels[cell * 4 + 2]
      const gray = Math.round(0.299 * r + 0.587 * g + 0.114 * b)
      const mask = glyphs.masks[glyphs.lookup[light ? 255 - gray : gray]]
      const plain = light ? 0 : 255
      const color = settings.mode === 'color' ? [r, g, b] : [plain, plain, plain]
      const left = (cell % columns) * glyphs.width
      const top = Math.floor(cell / columns) * glyphs.height
      for (let y = 0; y < glyphs.height; y++) {
        let p = ((top + y) * width + left) * 4
        for (let x = 0; x < glyphs.width; x++, p += 4) {
          const a = mask[y * glyphs.width + x] / 255
          out[p] = bg[0] + (color[0] - bg[0]) * a
          out[p + 1] = bg[1] + (color[1] - bg[1]) * a
          out[p + 2] = bg[2] + (color[2] - bg[2]) * a
        }
      }
    }
    output.putImageData(image, 0, 0)
    return output.canvas
  }

  const run = async (audioOnly: boolean) => {
    const result = new Output({
      format: new Mp4OutputFormat(),
      target: new BufferTarget(),
    })
    const conversion = await Conversion.init({
      input: open(),
      output: result,
      video: audioOnly
        ? { discard: true }
        : {
            forceTranscode: true,
            process: render,
            processedWidth: width,
            processedHeight: height,
          },
      audio: { discard: !audioOnly && settings.audioMode !== 'original' },
    })
    const wantsAudio = audioOnly || (settings.audioMode === 'original' && hasAudio)
    const used = conversion.utilizedTracks.length
    if (!conversion.isValid || used < (audioOnly || !wantsAudio ? 1 : 2)) {
      throw new Error('Your browser cannot convert this video or its audio. Try Chrome, or choose Mute.')
    }
    if (!audioOnly) {
      conversion.onProgress = (value) => onProgress(Math.round(value * 100))
    }
    await conversion.execute()
    const buffer = result.target.buffer
    if (!buffer) throw new Error('No output was created.')
    return new Uint8Array(buffer)
  }

  const video = await run(false)
  if (settings.audioMode !== 'separate') {
    return new Blob([video], { type: 'video/mp4' })
  }
  const zip = zipSync(
    { 'ascii_video.mp4': video, 'original_audio.m4a': await run(true) },
    { level: 0 },
  )
  return new Blob([new Uint8Array(zip)], { type: 'application/zip' })
}
