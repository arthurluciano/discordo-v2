// A LiveKit server (apps/server/internal/media/livekit): we connect with the URL and token from VOICE_READY;
// nothing goes over the gateway.
import {
  ConnectionState,
  Room,
  RoomEvent,
  Track,
  VideoQuality,
  type LocalTrackPublication,
  type RemoteParticipant,
  type RemoteTrack as RemoteTrackOfRoom,
  type RemoteTrackPublication,
  type TrackPublishOptions,
  type VideoCodec,
} from 'livekit-client'
import type { MediaConnection, TrackName } from '@/lib/wire'
import { CODECS, firstOnGpu, probeFor, videoCodecs, type CodecChoice, type VideoCodecId } from './codecs'
import type { Encoding } from './presets'
import type { Quality, RemoteTrack, SendOp, TransportEvents, VoiceTransport } from './transport'

const SOURCES = {
  mic: Track.Source.Microphone,
  camera: Track.Source.Camera,
  screen: Track.Source.ScreenShare,
  'screen-audio': Track.Source.ScreenShareAudio,
} as const satisfies Record<TrackName, Track.Source>

export const sourceOf = (name: TrackName): Track.Source => SOURCES[name]

export const nameOf = (source: Track.Source): TrackName | undefined =>
  (Object.keys(SOURCES) as TrackName[]).find((name) => SOURCES[name] === source)

/** The best codec this browser can send (GPU first, see codecs.ts) that LiveKit takes (VP8 is its own default), and
 * whether it is encoded on the GPU. */
const bestCodec = async (
  track: MediaStreamTrack,
  maxBitrate: number | undefined,
  choice: CodecChoice | undefined,
): Promise<{ codec: VideoCodec; gpu: boolean }> => {
  const probe = probeFor(track, maxBitrate)
  const codecs = await videoCodecs(probe, choice)
  const id = codecs[0]?.mimeType.toLowerCase().replace('video/', '')

  return { codec: id && id in CODECS ? (id as VideoCodecId) : 'vp8', gpu: await firstOnGpu(codecs, probe) }
}

const publishOptions = async (
  name: TrackName,
  track: MediaStreamTrack,
  encoding: Encoding | undefined,
): Promise<TrackPublishOptions> => {
  const options: TrackPublishOptions = { source: SOURCES[name] }
  if (name === 'mic' || name === 'screen-audio')
    return encoding ? { ...options, audioPreset: { maxBitrate: encoding.maxBitrate } } : options
  // LiveKit also sends a VP8 backup of VP9/AV1 for viewers that cannot decode them.
  // Simulcast is one encode per layer: on the CPU that makes the whole share stutter, so it sends one.
  const { codec, gpu } = await bestCodec(track, encoding?.maxBitrate, encoding?.codec)
  const video: TrackPublishOptions = { ...options, simulcast: gpu, videoCodec: codec }

  // Left alone, the SDK sends VP9/AV1 in SVC layers (L1T3, L3T3), which Chrome encodes on the CPU: on Windows an NVIDIA
  // GPU only takes AV1 without them. It obeys L1T1 only with simulcast on, so one encode is simulcast with no extra layer.
  if (codec === 'vp9' || codec === 'av1') {
    video.simulcast = true
    video.scalabilityMode = 'L1T1'
    if (!gpu) video.screenShareSimulcastLayers = video.videoSimulcastLayers = []
  }

  if (!encoding) return video
  const { codec: _, degradation, ...limits } = encoding

  return {
    ...video,
    ...(degradation ? { degradationPreference: degradation } : {}),
    ...(name === 'camera' ? { videoEncoding: limits } : { screenShareEncoding: limits }),
  }
}

const QUALITIES: Record<Quality, VideoQuality> = {
  auto: VideoQuality.HIGH, // with adaptiveStream off LiveKit has no auto mode; the SFU still drops layers under congestion
  high: VideoQuality.HIGH,
  medium: VideoQuality.MEDIUM,
  low: VideoQuality.LOW,
}

const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

/** `source` is the caller's track, `sent` what goes out: for video, a clone of it. */
type Published = { pub: LocalTrackPublication; encoding: string; source: MediaStreamTrack; sent: MediaStreamTrack }

export const createLiveKitTransport = (
  _send: SendOp,
  events: TransportEvents,
  connection: MediaConnection,
): VoiceTransport => {
  let closed = false
  // adaptiveStream stays off: the UI renders the raw MediaStreamTracks rather than track.attach(), so LiveKit
  // would think no one is watching and pause the video. Video is subscribed explicitly instead.
  const room = new Room({ adaptiveStream: false, dynacast: true, stopLocalTrackOnUnpublish: false })
  const published = new Map<TrackName, Published>()
  const copies = new Set<MediaStreamTrack>() // the clones being sent: ours to stop, or the capture goes on
  const wants = new Map<string, Quality>() // `${userId}/${name}` of the video we asked for
  let queue = Promise.resolve()

  /** `gone` is a track just unsubscribed: LiveKit says so while its publication still holds it. */
  const emit = (gone?: RemoteTrackOfRoom) => {
    if (closed) return
    const tracks: RemoteTrack[] = []
    for (const p of room.remoteParticipants.values()) {
      for (const pub of p.trackPublications.values()) {
        const name = nameOf(pub.source)
        if (name && pub.track && pub.track !== gone)
          tracks.push({ userId: p.identity, name, track: pub.track.mediaStreamTrack })
      }
    }
    events.onRemoteTracks(tracks)
  }

  const apply = (pub: RemoteTrackPublication, p: RemoteParticipant) => {
    const name = nameOf(pub.source)
    if (!name) return
    const quality = wants.get(`${p.identity}/${name}`)
    pub.setSubscribed(pub.kind === Track.Kind.Audio || quality !== undefined)
    if (quality) pub.setVideoQuality(QUALITIES[quality])
  }

  room
    .on(RoomEvent.TrackPublished, apply)
    .on(RoomEvent.TrackSubscribed, () => emit())
    .on(RoomEvent.TrackUnsubscribed, emit)
    .on(RoomEvent.ParticipantDisconnected, () => emit())
    .on(RoomEvent.ConnectionStateChanged, (s) => {
      if (closed) return
      events.onState(
        s === ConnectionState.Connected ? 'connected' : s === ConnectionState.Disconnected ? 'failed' : 'connecting',
      )
    })

  const connected = (
    connection.url && connection.token
      ? room.connect(connection.url, connection.token, { autoSubscribe: false })
      : Promise.reject(new Error('o servidor não enviou o endereço e a credencial'))
  ).then(() => {
    // TrackPublished only fires for tracks published after we joined.
    for (const p of room.remoteParticipants.values()) p.trackPublications.forEach((pub) => apply(pub, p))
  })
  const ready = connected.then(
    () => true,
    (cause) => {
      if (!closed) {
        events.onError(`Falha ao conectar à mídia: ${message(cause)}`)
        events.onState('failed')
      }
      return false
    },
  )

  const stopCopy = (track: MediaStreamTrack) => {
    if (copies.delete(track)) track.stop()
  }

  const publish = async (name: TrackName, track: MediaStreamTrack | null, encoding?: Encoding) => {
    if (!(await ready) || closed) return
    const local = room.localParticipant
    const current = published.get(name)
    const key = JSON.stringify(encoding ?? null)
    // LiveKit sets the encodings when publishing, so a new one means publishing again.
    if (current && (!track || current.encoding !== key)) {
      published.delete(name)
      if (current.pub.track) await local.unpublishTrack(current.pub.track, false)
      stopCopy(current.sent)
    } else if (current && track) {
      if (current.source === track) return

      await current.pub.track?.replaceTrack(track, true)
      stopCopy(current.sent)
      published.set(name, { ...current, source: track, sent: track })
      return
    }

    if (!track) return

    // LiveKit knows a publication by its track's ID: publishing the same track again (a new quality) while the server
    // still has the old one waits in line there and may never be answered. A clone has an ID of its own.
    const options = await publishOptions(name, track, encoding)
    const sent = track.kind === 'video' ? track.clone() : track

    if (sent !== track) {
      sent.contentHint = track.contentHint
      copies.add(sent)
    }

    try {
      if (closed) throw new Error('a chamada terminou')

      published.set(name, { pub: await local.publishTrack(sent, options), encoding: key, source: track, sent })
    } catch (cause) {
      stopCopy(sent)
      throw cause
    }
  }

  return {
    // Serialized so a quick publish/unpublish pair applies in order; failures are reported, not thrown.
    publish: (name, track, encoding) => {
      queue = queue
        .then(() => publish(name, track, encoding))
        .catch((cause) => {
          if (!closed) events.onError(`Falha ao transmitir: ${message(cause)}`)
        })
      return queue
    },
    subscribe: (userId, track, on, quality = 'auto') => {
      const key = `${userId}/${track}`
      if (on) wants.set(key, quality)
      else wants.delete(key)
      const p = room.remoteParticipants.get(userId)
      const pub = p?.getTrackPublication(SOURCES[track])
      if (p && pub) apply(pub, p)
    },
    handle: () => {},
    getStats: async (name, userId) => {
      const track = userId
        ? room.remoteParticipants.get(userId)?.getTrackPublication(SOURCES[name])?.track
        : published.get(name)?.pub.track

      return (await track?.getRTCStatsReport()) ?? null
    },
    close: () => {
      closed = true
      void room.disconnect(false) // the caller owns the local tracks
      copies.forEach(stopCopy)
    },
  }
}
