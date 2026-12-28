import { RoomEvent, Track } from 'livekit-client'
import { describe, expect, it, vi } from 'vitest'
import type { TrackName } from '@/lib/wire'
import { createLiveKitTransport, nameOf, sourceOf } from './livekit'
import type { RemoteTrack } from './transport'

// Just enough Room for what the transport does with it.
const { FakeRoom } = vi.hoisted(() => {
  class FakeRoom {
    static last: FakeRoom

    handlers = new Map<string, (...args: unknown[]) => void>()
    remoteParticipants = new Map<string, unknown>()
    localParticipant = {
      publishTrack: vi.fn(async (track: unknown, _options?: unknown) => ({ track: { mediaStreamTrack: track } })),
      unpublishTrack: vi.fn(async () => {}),
    }
    connect = async () => {}
    disconnect = async () => {}

    constructor() {
      FakeRoom.last = this
    }

    on(event: string, handler: (...args: unknown[]) => void) {
      this.handlers.set(event, handler)
      return this
    }
  }

  return { FakeRoom }
})

vi.mock('livekit-client', async (original) => ({ ...(await original<object>()), Room: FakeRoom }))

const connect = () => {
  let remote: RemoteTrack[] = []
  const onError = vi.fn()
  const transport = createLiveKitTransport(
    () => true,
    { onRemoteTracks: (tracks) => (remote = tracks), onState: () => {}, onError },
    { kind: 'livekit', url: 'ws://livekit.test', token: 'token' },
  )

  return { transport, room: FakeRoom.last, onError, remote: () => remote }
}

let ids = 0

const videoTrack = () => {
  const track = { id: `track-${++ids}`, kind: 'video', contentHint: 'detail', stop: vi.fn(), clone: vi.fn(videoTrack) }

  return track as typeof track & MediaStreamTrack
}

describe('LiveKit track sources', () => {
  it('maps every track name to its source and back', () => {
    const names: TrackName[] = ['mic', 'camera', 'screen', 'screen-audio']
    expect(names.map(sourceOf)).toEqual([
      Track.Source.Microphone,
      Track.Source.Camera,
      Track.Source.ScreenShare,
      Track.Source.ScreenShareAudio,
    ])
    for (const name of names) expect(nameOf(sourceOf(name))).toBe(name)
  })

  it('ignores sources we do not publish', () => {
    expect(nameOf(Track.Source.Unknown)).toBeUndefined()
  })
})

describe('LiveKit publishing', () => {
  it('republishes a new quality under another track ID, and stops only its own copies', async () => {
    const { transport, room, onError } = connect()
    const screen = videoTrack()

    await transport.publish('screen', screen, { maxBitrate: 3_000_000 })
    await transport.publish('screen', screen, { maxBitrate: 6_000_000 })

    const [first, second] = room.localParticipant.publishTrack.mock.calls.map(([t]) => t as typeof screen)
    expect(onError).not.toHaveBeenCalled()
    expect(first!.id).not.toBe(second!.id)
    expect(first!.stop).toHaveBeenCalled()
    expect(second!.stop).not.toHaveBeenCalled()

    transport.close()
    expect(second!.stop).toHaveBeenCalled()
    expect(screen.stop).not.toHaveBeenCalled()
  })

  it('says what to give up under pressure, instead of the SDK always giving up frames of a screen', async () => {
    const { transport, room } = connect()

    await transport.publish('screen', videoTrack(), { maxBitrate: 12_000_000, degradation: 'maintain-framerate' })

    expect(room.localParticipant.publishTrack).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        degradationPreference: 'maintain-framerate',
        screenShareEncoding: { maxBitrate: 12_000_000 },
      }),
    )
  })

  it('sends AV1 without SVC layers, which would put it on the CPU', async () => {
    vi.stubGlobal('RTCRtpSender', { getCapabilities: () => ({ codecs: [{ mimeType: 'video/AV1' }] }) })
    const { transport, room } = connect()

    await transport.publish('screen', videoTrack(), { maxBitrate: 12_000_000, codec: 'av1' })
    vi.unstubAllGlobals()

    // No GPU here: a single encode.
    expect(room.localParticipant.publishTrack).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        videoCodec: 'av1',
        simulcast: true,
        scalabilityMode: 'L1T1',
        screenShareSimulcastLayers: [],
      }),
    )
  })

  it('stops the copy of a track that could not be published', async () => {
    const { transport, room, onError } = connect()
    const screen = videoTrack()
    room.localParticipant.publishTrack.mockRejectedValueOnce(new Error('timed out'))

    await transport.publish('screen', screen, { maxBitrate: 3_000_000 })

    expect(onError).toHaveBeenCalledWith('Falha ao transmitir: timed out')
    expect(screen.clone.mock.results[0]!.value.stop).toHaveBeenCalled()
  })
})

describe('LiveKit receiving', () => {
  it('drops an unsubscribed track although its publication still holds it', () => {
    const { room, remote } = connect()
    const publication = () => ({ source: Track.Source.ScreenShare, track: { mediaStreamTrack: videoTrack() } })
    const old = publication()
    const fresh = publication()
    room.remoteParticipants.set('ana', {
      identity: 'ana',
      trackPublications: new Map([
        ['old', old],
        ['fresh', fresh],
      ]),
    })

    room.handlers.get(RoomEvent.TrackUnsubscribed)!(old.track)

    expect(remote()).toEqual([{ userId: 'ana', name: 'screen', track: fresh.track.mediaStreamTrack }])
  })
})
