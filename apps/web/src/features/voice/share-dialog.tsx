// The screen share dialog: one stage that goes from choosing what to show, to checking it, to being live.
// The page cannot list the computer's screens and windows (only the browser can), so each choice opens the browser's
// picker already on that kind of source, and what was picked shows here before anyone sees it.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { motion } from 'motion/react'
import { ArrowLeft, MonitorUp, Volume2, VolumeX } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { EDITORIAL_EASE, useTransition } from '@/design/motion'
import {
  captureError,
  captureScreen,
  type ScreenAudio,
  type ScreenSource,
  type ScreenSurface,
} from '@/lib/media/capture'
import { CODECS, hardwareCodecs, sendableCodecs, type CodecChoice } from '@/lib/media/codecs'
import { RESOLUTIONS, screenConstraints, screenEncoding, type Resolution, type ScreenPreset } from '@/lib/media/presets'
import { encoderDetails, encoderStats } from '@/lib/media/stats'
import { cn } from '@/lib/utils'
import { TrackPreview } from './track-preview'
import { useTrackStats } from './use-track-stats'
import { useVoice, voice } from './voice-session'

const SURFACES: { surface: ScreenSurface; label: string; description: string }[] = [
  { surface: 'monitor', label: 'Tela inteira', description: 'Tudo o que aparece no monitor' },
  { surface: 'window', label: 'Janela', description: 'Um aplicativo, mesmo atrás de outros' },
  { surface: 'browser', label: 'Aba do navegador', description: 'Uma página, com o som dela' },
]

const AUDIO_CHOICES: { value: ScreenAudio; label: string; hint: string }[] = [
  {
    value: 'source',
    label: 'Só da fonte',
    hint: 'Vai o som da janela ou aba escolhida. Tela inteira vai sem som.',
  },
  { value: 'system', label: 'Todo o sistema', hint: 'Vai tudo o que toca no computador, de qualquer programa.' },
  { value: 'none', label: 'Sem som', hint: 'Vai só a imagem.' },
]

const RESOLUTION_CHOICES = Object.entries(RESOLUTIONS).map(([value, { label }]) => ({
  value: value as Resolution,
  label,
}))

const FPS_CHOICES = [
  { value: 30, label: '30 fps' },
  { value: 60, label: '60 fps' },
] as const

const isCancel = (cause: unknown) => cause instanceof DOMException && cause.name === 'NotAllowedError'

/** Which codecs the GPU encodes at this quality (asked again when it changes: support depends on it). */
const useHardwareCodecs = (preset: ScreenPreset, open: boolean) => {
  const [hardware, setHardware] = useState<ReadonlySet<string> | null>(null)

  useEffect(() => {
    if (!open) return

    let stale = false
    const { width, height } = RESOLUTIONS[preset.resolution]
    const probe = { width, height, framerate: preset.fps, bitrate: screenEncoding(preset).maxBitrate }

    void hardwareCodecs(probe).then((found) => {
      if (!stale) setHardware(found)
    })

    return () => {
      stale = true
    }
  }, [preset, open])

  return hardware
}

type ChoiceProps<T extends string | number> = {
  label: string
  options: readonly { value: T; label: string }[]
  value: T
  onChange: (value: T) => void
}

/** One of a few: native radios (so arrow keys work) drawn as a single strip. */
const Choice = <T extends string | number>({ label, options, value, onChange }: ChoiceProps<T>) => {
  const name = useId()

  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 text-xs font-semibold text-fog">{label}</legend>

      <div className="flex rounded-lg bg-surface-input p-1">
        {options.map((o) => (
          <label
            key={o.value}
            className="relative flex min-h-8 min-w-0 flex-1 cursor-pointer items-center justify-center rounded-md px-1 text-center text-sm leading-tight font-semibold text-fog transition-colors hover:text-snow has-checked:bg-surface-active has-checked:text-snow has-focus-visible:ring-2 has-focus-visible:ring-ring max-sm:text-xs max-md:min-h-10"
          >
            <input
              type="radio"
              name={name}
              checked={o.value === value}
              onChange={() => onChange(o.value)}
              className="sr-only"
            />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  )
}

const LIT = 'bg-blurple transition-shadow duration-300 group-hover:shadow-[0_0_2rem_var(--color-blurple)]'

const UNLIT = 'bg-white/10'

/** A small monitor where only what would be shared is lit. */
const SurfaceDrawing = ({ surface }: { surface: ScreenSurface }) => (
  <span aria-hidden className="mx-auto block w-full max-sm:w-[clamp(4.5rem,28%,7rem)] max-sm:shrink-0 sm:max-w-[30dvh]">
    <span
      className={cn(
        'relative block aspect-[16/10] rounded-lg border-2 border-white/25 transition-colors group-hover:border-white/50',
        surface === 'monitor' && LIT,
      )}
    >
      {surface === 'browser' ? (
        <span className="absolute inset-x-[14%] inset-y-[16%] flex flex-col">
          <span className="flex h-[18%] gap-[3%]">
            <span className="w-[30%] rounded-t-sm bg-blurple" />
            <span className={cn('w-[24%] rounded-t-sm', UNLIT)} />
            <span className={cn('w-[24%] rounded-t-sm', UNLIT)} />
          </span>
          <span className={cn('flex-1 rounded-sm rounded-tl-none', LIT)} />
        </span>
      ) : (
        <>
          <span
            className={cn(
              'absolute top-[14%] left-[10%] h-[48%] w-[46%] rounded-sm',
              surface === 'monitor' ? 'bg-white/25' : UNLIT,
            )}
          />
          <span
            className={cn(
              'absolute right-[10%] bottom-[14%] h-[52%] w-[52%] rounded-sm',
              surface === 'monitor' ? 'bg-white/40' : LIT,
            )}
          />
        </>
      )}
    </span>

    <span className="mx-auto block h-2 w-[14%] bg-white/25" />
    <span className="mx-auto block h-0.5 w-[34%] rounded-full bg-white/25" />
  </span>
)

const SurfaceChooser = ({ disabled, onPick }: { disabled: boolean; onPick: (surface: ScreenSurface) => void }) => (
  <div
    role="group"
    aria-label="O que mostrar"
    className="grid items-center gap-1 p-2 sm:min-h-[inherit] sm:grid-cols-3 sm:content-center sm:items-start sm:gap-4 sm:p-[min(2rem,3dvh)]"
  >
    {SURFACES.map(({ surface, label, description }) => (
      <button
        key={surface}
        type="button"
        disabled={disabled}
        onClick={() => onPick(surface)}
        className="group flex items-center gap-4 rounded-xl p-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-blurple-soft disabled:cursor-wait disabled:opacity-50 sm:flex-col sm:gap-[min(1.25rem,2dvh)] sm:p-2 sm:text-center"
      >
        <SurfaceDrawing surface={surface} />

        <span>
          <span className="block text-base font-bold text-white">{label}</span>
          <span className="mt-0.5 block text-xs text-white/65">{description}</span>
        </span>
      </button>
    ))}
  </div>
)

/** The light of the picture spilling out from behind the stage, as an LED strip behind a monitor. */
const Glow = ({ track }: { track: MediaStreamTrack | null }) => {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    if (!track) return

    const video = document.createElement('video')
    video.muted = true
    video.autoplay = true
    video.srcObject = new MediaStream([track])

    // A handful of pixels a few times a second: the blur hides both, and the encoder keeps the GPU.
    const timer = setInterval(() => {
      const canvas = ref.current
      if (canvas && video.videoWidth) canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height)
    }, 200)

    return () => {
      clearInterval(timer)
      video.srcObject = null
    }
  }, [track])

  if (!track) return null

  return (
    <canvas
      ref={ref}
      width={16}
      height={9}
      aria-hidden
      className="pointer-events-none absolute inset-0 -z-10 size-full scale-x-[1.03] scale-y-[1.06] opacity-70 blur-2xl"
    />
  )
}

const Badge = ({ className, children }: { className?: string; children: ReactNode }) => (
  <span
    className={cn(
      'flex items-center gap-1.5 rounded-full bg-black/70 px-3 py-1 text-xs font-semibold text-white',
      className,
    )}
  >
    {children}
  </span>
)

const QualitySettings = ({ preset, hardware }: { preset: ScreenPreset; hardware: ReadonlySet<string> | null }) => {
  const codecId = useId()
  const set = (patch: Partial<ScreenPreset>) => void voice.setScreenPreset({ ...preset, ...patch })
  const mbps = (screenEncoding(preset).maxBitrate / 1_000_000).toLocaleString('pt-BR')

  const codecLabel = (id: keyof typeof CODECS) =>
    `${CODECS[id]}${hardware === null ? '' : hardware.has(`video/${id}`) ? ' (GPU)' : ' (CPU)'}`

  return (
    <div className="grid gap-3">
      <div className="grid gap-4 md:grid-cols-[1.7fr_1fr_1fr]">
        <Choice
          label="Resolução"
          options={RESOLUTION_CHOICES}
          value={preset.resolution}
          onChange={(resolution) => set({ resolution })}
        />

        <Choice label="Fluidez" options={FPS_CHOICES} value={preset.fps} onChange={(fps) => set({ fps })} />

        <div className="min-w-0">
          <label htmlFor={codecId} className="mb-1.5 block text-xs font-semibold text-fog">
            Codec
          </label>

          <Select value={preset.codec ?? 'auto'} onValueChange={(codec) => set({ codec: codec as CodecChoice })}>
            <SelectTrigger id={codecId} className="h-10! w-full max-md:h-12!">
              <SelectValue />
            </SelectTrigger>

            <SelectContent position="popper">
              <SelectItem value="auto">Automático</SelectItem>
              {sendableCodecs().map((id) => (
                <SelectItem key={id} value={id}>
                  {codecLabel(id)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <p className="text-xs text-greyple">
        {preset.fps === 30 ? 'Boa para texto e código.' : 'Boa para jogos e vídeos.'} Usa até {mbps} Mbps do seu envio.
      </p>
    </div>
  )
}

const AudioSettings = () => {
  const audio = useVoice((s) => s.prefs.screenAudio)

  return (
    <div className="grid gap-3">
      <Choice label="Som" options={AUDIO_CHOICES} value={audio} onChange={voice.setScreenAudio} />
      <p className="text-xs text-greyple">{AUDIO_CHOICES.find((c) => c.value === audio)?.hint}</p>
    </div>
  )
}

const TEXT = {
  choose: { title: 'O que você quer mostrar?', description: 'Ninguém vê nada até você clicar em Transmitir.' },
  change: {
    title: 'Trocar o que está mostrando',
    description: 'A transmissão continua até você escolher outra fonte.',
  },
  check: { title: 'Confira antes de transmitir', description: 'Só você está vendo esta prévia.' },
  live: { title: 'Você está ao vivo', description: 'Mudanças na qualidade chegam na hora a quem assiste.' },
}

export const ShareDialog = ({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) => {
  const { live, preset, audio } = useVoice((s) => ({
    live: s.screen,
    preset: s.prefs.screen,
    audio: s.prefs.screenAudio,
  }))
  const hardware = useHardwareCodecs(preset, open)
  const sent = useTrackStats(encoderStats, 'screen', open && live !== null)
  const transition = useTransition(EDITORIAL_EASE)

  // Picked but not shared yet: ours to stop until it goes live.
  const [preview, setPreview] = useState<ScreenSource | null>(null)
  const [picking, setPicking] = useState(false)
  const [changing, setChanging] = useState(false) // picking another source with one already on the stage
  const [error, setError] = useState<string | null>(null)

  const previewRef = useRef(preview)
  previewRef.current = preview

  const openRef = useRef(open)
  openRef.current = open

  const dropPreview = () => {
    previewRef.current?.video.stop()
    previewRef.current?.audio?.stop()
  }

  // Closing the dialog drops a preview that never went live.
  useEffect(() => {
    if (open) return

    dropPreview()
    setPreview(null)
    setChanging(false)
    setError(null)
  }, [open])

  // So does leaving the call with the dialog still open (the controls unmount).
  useEffect(
    () => () => {
      openRef.current = false
      dropPreview()
    },
    [],
  )

  // The browser's own "stop sharing" bar ends a preview too.
  useEffect(() => {
    if (!preview) return

    const ended = () => setPreview(null)
    preview.video.addEventListener('ended', ended)

    return () => preview.video.removeEventListener('ended', ended)
  }, [preview])

  // A quality change while previewing: what is shown follows it.
  useEffect(() => {
    void preview?.video.applyConstraints(screenConstraints(preset)).catch(() => {})
  }, [preview, preset])

  const pick = async (surface: ScreenSurface) => {
    setPicking(true)
    setError(null)

    try {
      const source = await captureScreen(preset, { surface, audio })

      if (live) {
        // Already live: the browser's picker was the confirmation, so the new source replaces the old at once.
        await voice.switchScreen(source)
      } else if (!openRef.current) {
        // The dialog was closed with the browser's picker still up: nobody would see this capture run.
        source.video.stop()
        source.audio?.stop()
      } else {
        dropPreview()
        setPreview(source)
      }

      setChanging(false)
    } catch (cause) {
      if (!isCancel(cause)) setError(captureError(cause, 'screen'))
    } finally {
      setPicking(false)
    }
  }

  const goLive = () => {
    if (!preview) return

    previewRef.current = null // the call owns the tracks from here on
    setPreview(null)
    void voice.startScreen(preview)
    onOpenChange(false)
  }

  const stop = () => {
    void voice.stopScreen()
    onOpenChange(false)
  }

  const source = preview?.video ?? live
  const shown = changing ? null : source
  const text = TEXT[shown ? (live ? 'live' : 'check') : live ? 'change' : 'choose']

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[94dvh] flex-col gap-0 overflow-hidden bg-surface-content p-0 sm:max-w-[min(56rem,calc(100%-2rem))]">
        <DialogHeader className="shrink-0 gap-1.5 p-4 pr-12 pb-1 sm:px-7 sm:pt-[min(1.75rem,3dvh)] sm:pr-14">
          <DialogTitle className="text-xl font-extrabold tracking-tight text-snow sm:text-2xl">
            {text.title}
          </DialogTitle>
          <DialogDescription>{text.description}</DialogDescription>
        </DialogHeader>

        {/* Only this scrolls: on a short screen the buttons below stay in reach. */}
        <div className="grid min-h-0 gap-4 overflow-x-hidden overflow-y-auto mask-[linear-gradient(transparent,black_1rem)] px-4 pt-4 pb-5 sm:gap-5 sm:px-7">
          <div className="relative min-w-0">
            <Glow track={shown} />

            <motion.div
              key={shown ? 'picture' : 'chooser'}
              initial={{ opacity: 0, scale: 0.985 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={transition}
              className={cn(
                'relative overflow-hidden rounded-2xl',
                shown
                  ? 'aspect-video max-h-[52dvh] w-full bg-black/40 sm:aspect-auto sm:h-[min(28rem,52dvh)]' // its light shows beside a picture that does not fill it
                  : 'bg-black sm:min-h-[min(28rem,52dvh)]',
              )}
            >
              {shown ? (
                <>
                  <TrackPreview track={shown} placeholder={null} />

                  <span className="absolute inset-x-3 top-3 flex flex-wrap gap-2">
                    {live ? (
                      <>
                        <Badge className="bg-ekko-red">
                          <span aria-hidden className="size-2 rounded-full bg-white" />
                          Ao vivo
                        </Badge>
                        {sent ? <Badge>{encoderDetails(sent)}</Badge> : null}
                      </>
                    ) : (
                      <Badge>
                        {preview?.audio ? (
                          <Volume2 className="size-3.5" aria-hidden />
                        ) : (
                          <VolumeX className="size-3.5" aria-hidden />
                        )}
                        {preview?.audio ? 'Com som' : 'Sem som'}
                      </Badge>
                    )}
                  </span>
                </>
              ) : (
                <SurfaceChooser disabled={picking} onPick={(surface) => void pick(surface)} />
              )}
            </motion.div>
          </div>

          {shown ? <QualitySettings preset={preset} hardware={hardware} /> : <AudioSettings />}

          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>

        {source ? (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 sm:px-7">
            {changing ? (
              <Button type="button" variant="ghost" onClick={() => setChanging(false)}>
                <ArrowLeft aria-hidden />
                Voltar
              </Button>
            ) : (
              <>
                <Button type="button" variant="ghost" className="max-sm:px-2" onClick={() => setChanging(true)}>
                  Trocar fonte
                </Button>

                {live ? (
                  <Button type="button" size="lg" variant="destructive" className="max-sm:px-3" onClick={stop}>
                    Parar transmissão
                  </Button>
                ) : (
                  <Button type="button" size="lg" onClick={goLive}>
                    <MonitorUp aria-hidden />
                    Transmitir
                  </Button>
                )}
              </>
            )}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
