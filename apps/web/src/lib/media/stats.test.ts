import { describe, expect, it } from 'vitest'
import { encoderDetails, encoderLabel, encoderStats, receiverDetails, receiverStats } from './stats'

const report = (entries: Record<string, unknown>[]) =>
  new Map(entries.map((e, i) => [(e.id as string | undefined) ?? String(i), e])) as unknown as RTCStatsReport

describe('encoder stats', () => {
  it('sums simulcast layers and reports the largest one', () => {
    const layer = {
      type: 'outbound-rtp',
      encoderImplementation: 'SimulcastEncoderAdapter (ExternalEncoder)',
      powerEfficientEncoder: true,
    }
    const first = encoderStats(
      report([
        { type: 'codec', id: 'c1', mimeType: 'video/H264', timestamp: 1000 },
        {
          ...layer,
          codecId: 'c1',
          timestamp: 1000,
          bytesSent: 1000,
          frameWidth: 640,
          frameHeight: 360,
          framesPerSecond: 30,
        },
        { ...layer, timestamp: 1000, bytesSent: 4000, frameWidth: 1920, frameHeight: 1080, framesPerSecond: 29.6 },
        { type: 'media-source', timestamp: 1000 },
      ]),
      null,
    )
    expect(first).toMatchObject({
      width: 1920,
      height: 1080,
      fps: 29.6,
      bitrate: null,
      bytesSent: 5000,
      hardware: true,
    })
    const second = encoderStats(
      report([
        { ...layer, timestamp: 3000, bytesSent: 251_000 },
        { ...layer, timestamp: 3000, bytesSent: 254_000, frameWidth: 1920, frameHeight: 1080, framesPerSecond: 30 },
      ]),
      first,
    )
    expect(second.bitrate).toBe(2_000_000)
    expect(first.codec).toBe('H264')
    expect(encoderLabel({ ...second, codec: first.codec })).toBe(
      'Codificação: GPU (H264, SimulcastEncoderAdapter (ExternalEncoder))',
    )
    expect(encoderDetails(second)).toBe('1920×1080 · 30 fps · 2,0 Mbps')
  })

  it('says CPU or unknown', () => {
    const cpu = encoderStats(
      report([{ type: 'outbound-rtp', timestamp: 1, encoderImplementation: 'libvpx', powerEfficientEncoder: false }]),
      null,
    )
    expect(encoderLabel(cpu)).toBe('Codificação: CPU (libvpx)')
    const unknown = encoderStats(report([]), null)
    expect(encoderLabel(unknown)).toBe('Codificação: desconhecida')
    expect(encoderDetails(unknown)).toBe('Sem dados ainda')
  })
})

describe('limit', () => {
  it('says what the browser cuts quality for', () => {
    const report = new Map([
      [
        'a',
        { type: 'outbound-rtp', timestamp: 1, frameWidth: 1920, frameHeight: 1080, qualityLimitationReason: 'cpu' },
      ],
    ]) as unknown as RTCStatsReport
    const s = encoderStats(report, null)
    expect(s.limit).toBe('cpu')
    expect(encoderDetails(s)).toContain('limitada pela CPU')
  })
})

describe('receiver stats', () => {
  const at = (timestamp: number, counters: Record<string, number>) =>
    report([
      { type: 'codec', id: 'c1', mimeType: 'video/VP9' },
      { type: 'candidate-pair', nominated: true, state: 'succeeded', currentRoundTripTime: 0.042 },
      {
        type: 'inbound-rtp',
        codecId: 'c1',
        timestamp,
        frameWidth: 1920,
        frameHeight: 1080,
        framesPerSecond: 60,
        jitter: 0.003,
        freezeCount: 1,
        ...counters,
      },
    ])

  it('measures bitrate and loss since the previous sample', () => {
    const first = receiverStats(at(1000, { bytesReceived: 1000, packetsReceived: 100, packetsLost: 100 }), null)
    expect(first).toMatchObject({ bitrate: null, loss: 50 })

    const second = receiverStats(at(3000, { bytesReceived: 1_001_000, packetsReceived: 198, packetsLost: 102 }), first)
    expect(receiverDetails(second)).toEqual([
      '1920×1080 · 60 fps · 4,0 Mbps · VP9',
      'ping 42 ms · jitter 3 ms · perda 2,0% · travadas 1',
    ])
  })

  it('starts over when the video was published again', () => {
    const old = receiverStats(at(1000, { bytesReceived: 9_000_000, packetsReceived: 9000, packetsLost: 50 }), null)
    const fresh = receiverStats(at(3000, { bytesReceived: 5000, packetsReceived: 10, packetsLost: 0 }), old)

    expect(fresh).toMatchObject({ bitrate: null, loss: 0 })
  })

  it('has nothing to say before the video arrives', () => {
    expect(receiverDetails(receiverStats(report([]), null))).toEqual(['Sem dados ainda'])
  })
})
