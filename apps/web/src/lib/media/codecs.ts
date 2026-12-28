// Which video codec to send: whatever the browser has, GPU (hardware) encoders first, CPU last.

type Codec = { mimeType: string; sdpFmtpLine?: string }

/** Within a tier, cheapest to encode and most widely decoded first: viewers must decode what we pick.
 * H.265 is left out (few browsers decode it); RTX/RED/FEC are not codecs and keep their place at the end. */
export const CODECS = { h264: 'H.264', vp8: 'VP8', vp9: 'VP9', av1: 'AV1' } as const

export type VideoCodecId = keyof typeof CODECS

/** 'auto' follows the GPU-first order; a codec puts that one first (the rest stay as fallbacks). */
export type CodecChoice = 'auto' | VideoCodecId

export const isCodecChoice = (v: unknown): v is CodecChoice => v === 'auto' || (typeof v === 'string' && v in CODECS)

const ORDER = Object.keys(CODECS).map((id) => `video/${id}`)

export type Probe = { width: number; height: number; framerate: number; bitrate: number }

// -3: what was measured before H.264 went out as Baseline says CPU for GPUs that can encode it.
const MEASURED_KEY = 'discordo:codec-hardware-3'

// shortcut: keyed by height and frame rate only; a window share of odd size misses the screen preset's entry.
const measuredKey = (mime: string, { height, framerate }: Pick<Probe, 'height' | 'framerate'>) =>
  `${mime}|${height}|${Math.round(framerate)}`

const loadMeasured = (): Record<string, boolean> => {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(MEASURED_KEY) ?? '{}')
    return typeof saved === 'object' && saved !== null ? (saved as Record<string, boolean>) : {}
  } catch {
    return {}
  }
}

/** What the encoder really used while sending (getStats' powerEfficientEncoder), which beats the browser's
 * guess in encodingInfo: Chrome answers "not power efficient" for codecs it then encodes on the GPU. */
export const rememberEncoder = (codec: string, probe: Pick<Probe, 'height' | 'framerate'>, hardware: boolean) => {
  const measured = loadMeasured()
  const key = measuredKey(`video/${codec.toLowerCase()}`, probe)
  if (measured[key] === hardware) return
  try {
    localStorage.setItem(MEASURED_KEY, JSON.stringify({ ...measured, [key]: hardware }))
  } catch {
    // Not remembered; the guess still applies.
  }
}

/** Codecs (lowercase MIME types) that would be encoded on the GPU at this size: measured when we have sent
 * with them before, otherwise as the browser says (power-efficient encoding). */
export const hardwareCodecs = async (probe: Probe): Promise<Set<string>> => {
  const hw = new Set<string>()
  const measured = loadMeasured()
  await Promise.all(
    ORDER.map(async (contentType) => {
      const known = measured[measuredKey(contentType, probe)]
      if (known !== undefined) {
        if (known) hw.add(contentType)
        return
      }
      if (await efficient(contentType, probe)) hw.add(contentType)
    }),
  )

  return hw
}

/** H.264 has to name its profile: on Windows and macOS Chrome encodes Constrained Baseline, what it assumes, on the CPU,
 * and Baseline, what we send (LiveKit's enabled_codecs), on the GPU. */
const CONTENT_TYPE: Record<string, string> = {
  'video/h264': 'video/H264;level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f',
}

/** What WebRTC would use: "power efficient" means a hardware encoder. WebCodecs is no guide, it has GPU encoders that
 * calls do not get (AV1 on Windows). */
const efficient = async (mime: string, probe: Probe) => {
  try {
    const video = { contentType: CONTENT_TYPE[mime] ?? mime, ...probe }
    const info = await navigator.mediaCapabilities?.encodingInfo({ type: 'webrtc', video })
    return Boolean(info?.supported && info.powerEfficient)
  } catch {
    return false // unknown to this browser
  }
}

/** Sends GPU codecs first, then the rest by ORDER; H.264 packetization-mode=1 before 0. */
export const orderCodecs = <C extends Codec>(
  codecs: readonly C[],
  hardware: ReadonlySet<string>,
  choice: CodecChoice = 'auto',
): C[] => {
  const rank = (c: C) => {
    const mime = c.mimeType.toLowerCase()
    const i = ORDER.indexOf(mime)
    if (i < 0) return 1000
    if (mime === `video/${choice}`) return -1
    const mode0 = mime === 'video/h264' && !/packetization-mode=1/.test(c.sdpFmtpLine ?? '') ? 0.5 : 0
    return (hardware.has(mime) ? 0 : ORDER.length) + i + mode0
  }

  return [...codecs].sort((a, b) => rank(a) - rank(b))
}

/** Probe for a video track: its own size, or 720p30 when the browser does not say. */
export const probeFor = (track: MediaStreamTrack, maxBitrate: number | undefined): Probe => {
  const s = track.getSettings?.() ?? {}

  return {
    width: s.width ?? 1280,
    height: s.height ?? 720,
    framerate: s.frameRate ?? 30,
    bitrate: maxBitrate ?? 2_500_000,
  }
}

const capabilities = () => globalThis.RTCRtpSender?.getCapabilities?.('video')?.codecs ?? []

/** The codecs this browser can send, best first. */
/** Whether the codec sent first (codecs[0] of videoCodecs) is encoded on the GPU at this size. */
export const firstOnGpu = async (codecs: readonly Codec[], probe: Probe) =>
  codecs[0] !== undefined && (await hardwareCodecs(probe)).has(codecs[0].mimeType.toLowerCase())

export const videoCodecs = async (probe: Probe, choice: CodecChoice = 'auto') =>
  orderCodecs(capabilities(), await hardwareCodecs(probe), choice)

/** The codecs of CODECS this browser can send. */
export const sendableCodecs = (): VideoCodecId[] => {
  const mimes = new Set(capabilities().map((c) => c.mimeType.toLowerCase()))

  return (Object.keys(CODECS) as VideoCodecId[]).filter((id) => mimes.has(`video/${id}`))
}
