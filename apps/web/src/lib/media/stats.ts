// What the browser says of the videos in a call, from WebRTC's getStats(): how it encodes one we send, and how one we
// receive arrives.

export type EncoderStats = {
  /** `encoderImplementation`, e.g. "ExternalEncoder", "libvpx" or "SimulcastEncoderAdapter (…)". */
  encoder: string | null
  /** e.g. "H264", "AV1". */
  codec: string | null
  /** `powerEfficientEncoder` (Chrome): true means a hardware (GPU) encoder. */
  hardware: boolean | null
  /** Of the largest layer being sent. */
  width: number | null
  height: number | null
  fps: number | null
  /** Bits per second over all layers since the previous sample; null on the first one. */
  bitrate: number | null
  bytesSent: number
  timestamp: number
  /** `qualityLimitationReason` of the largest layer: "cpu" or "bandwidth" when the browser is cutting quality. */
  limit: string | null
}

type Outbound = {
  type: string
  bytesSent?: number
  timestamp: number
  frameWidth?: number
  frameHeight?: number
  framesPerSecond?: number
  encoderImplementation?: string
  codecId?: string
  powerEfficientEncoder?: boolean
  qualityLimitationReason?: string
}

/** Sums the outbound-rtp entries of one sender (one per simulcast layer). */
export const encoderStats = (report: RTCStatsReport, previous: EncoderStats | null): EncoderStats => {
  const s: EncoderStats = {
    encoder: null,
    codec: null,
    hardware: null,
    width: null,
    height: null,
    fps: null,
    bitrate: null,
    bytesSent: 0,
    timestamp: 0,
    limit: null,
  }
  report.forEach((o: Outbound) => {
    if (o.type !== 'outbound-rtp') return
    s.bytesSent += o.bytesSent ?? 0
    s.timestamp = Math.max(s.timestamp, o.timestamp)
    s.encoder ??= o.encoderImplementation ?? null
    s.codec ??=
      (o.codecId && (report.get(o.codecId) as { mimeType?: string } | undefined)?.mimeType?.replace(/^video\//i, '')) ||
      null
    if (o.powerEfficientEncoder !== undefined) s.hardware = s.hardware === true || o.powerEfficientEncoder
    if (o.frameWidth && o.frameWidth > (s.width ?? 0)) {
      s.width = o.frameWidth
      s.height = o.frameHeight ?? null
      s.fps = o.framesPerSecond ?? null
      s.limit = o.qualityLimitationReason && o.qualityLimitationReason !== 'none' ? o.qualityLimitationReason : null
    }
  })
  const elapsed = previous ? (s.timestamp - previous.timestamp) / 1000 : 0
  if (previous && elapsed > 0) s.bitrate = Math.max(0, ((s.bytesSent - previous.bytesSent) * 8) / elapsed)

  return s
}

export const encoderLabel = ({ hardware, encoder, codec }: EncoderStats) => {
  const what = hardware === true ? 'GPU' : hardware === false ? 'CPU' : 'desconhecida'
  const detail = [codec, encoder].filter(Boolean).join(', ')

  return `Codificação: ${what}${detail ? ` (${detail})` : ''}`
}

const LIMITS: Record<string, string> = { cpu: 'limitada pela CPU', bandwidth: 'limitada pela rede' }

const decimal = (n: number) => n.toFixed(1).replace('.', ',')

const pictureDetails = ({
  width,
  height,
  fps,
  bitrate,
}: Pick<EncoderStats, 'width' | 'height' | 'fps' | 'bitrate'>) => [
  width && height ? `${width}×${height}` : null,
  fps ? `${Math.round(fps)} fps` : null,
  bitrate !== null ? `${decimal(bitrate / 1_000_000)} Mbps` : null,
]

export const encoderDetails = ({ limit, ...picture }: EncoderStats) =>
  [...pictureDetails(picture), limit ? (LIMITS[limit] ?? `limitada (${limit})`) : null].filter(Boolean).join(' · ') ||
  'Sem dados ainda'

export type ReceiverStats = {
  /** e.g. "H264", "AV1". */
  codec: string | null
  width: number | null
  height: number | null
  fps: number | null
  /** Bits per second since the previous sample; null on the first one. */
  bitrate: number | null
  /** Percent of the packets since the previous sample (of all, on the first one) that never arrived. */
  loss: number | null
  /** Milliseconds. */
  jitter: number | null
  /** Round trip to the media server, in milliseconds. */
  ping: number | null
  /** How many times the picture froze since it started; null where the browser does not count (Firefox). */
  freezes: number | null
  bytes: number
  packets: number
  lost: number
  timestamp: number
}

type Inbound = {
  type: string
  timestamp: number
  codecId?: string
  frameWidth?: number
  frameHeight?: number
  framesPerSecond?: number
  bytesReceived?: number
  packetsReceived?: number
  packetsLost?: number
  jitter?: number
  freezeCount?: number
}

type CandidatePair = { type: string; nominated?: boolean; state?: string; currentRoundTripTime?: number }

const ms = (seconds: number | undefined) => (seconds === undefined ? null : Math.round(seconds * 1000))

/** How one video we receive is arriving, from its receiver's report. */
export const receiverStats = (report: RTCStatsReport, previous: ReceiverStats | null): ReceiverStats => {
  let inbound: Inbound | undefined
  let ping: number | null = null

  report.forEach((o: Inbound & CandidatePair) => {
    if (o.type === 'inbound-rtp') inbound = o
    if (o.type === 'candidate-pair' && o.nominated && o.state === 'succeeded') ping = ms(o.currentRoundTripTime)
  })

  const bytes = inbound?.bytesReceived ?? 0
  const packets = inbound?.packetsReceived ?? 0
  const lost = inbound?.packetsLost ?? 0
  const timestamp = inbound?.timestamp ?? 0

  // The counters go back to zero when the video is published again: then there is nothing to compare with.
  const before = previous && previous.bytes <= bytes ? previous : null
  const elapsed = before ? (timestamp - before.timestamp) / 1000 : 0
  const newlyLost = Math.max(0, lost - (before?.lost ?? 0)) // a late packet takes one back
  const expected = packets - (before?.packets ?? 0) + newlyLost
  const codec = inbound?.codecId ? (report.get(inbound.codecId) as { mimeType?: string } | undefined) : undefined

  return {
    codec: codec?.mimeType?.replace(/^video\//i, '') ?? null,
    width: inbound?.frameWidth ?? null,
    height: inbound?.frameHeight ?? null,
    fps: inbound?.framesPerSecond ?? null,
    bitrate: before && elapsed > 0 ? ((bytes - before.bytes) * 8) / elapsed : null,
    loss: expected > 0 ? (newlyLost / expected) * 100 : null,
    jitter: ms(inbound?.jitter),
    ping,
    freezes: inbound?.freezeCount ?? null,
    bytes,
    packets,
    lost,
    timestamp,
  }
}

/** The picture on one line, the network on the other. */
export const receiverDetails = ({ codec, loss, jitter, ping, freezes, ...picture }: ReceiverStats): string[] => {
  const lines = [
    [...pictureDetails(picture), codec],
    [
      ping !== null ? `ping ${ping} ms` : null,
      jitter !== null ? `jitter ${jitter} ms` : null,
      loss !== null ? `perda ${decimal(loss)}%` : null,
      freezes !== null ? `travadas ${freezes}` : null,
    ],
  ].flatMap((parts) => parts.filter(Boolean).join(' · ') || [])

  return lines.length > 0 ? lines : ['Sem dados ainda']
}
