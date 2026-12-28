import { describe, expect, it } from 'vitest'
import { isScreenPreset, screenConstraints, screenEncoding, sendEncodings, updateEncodings } from './presets'

describe('screen presets', () => {
  it('caps capture at the preset', () => {
    expect(screenConstraints({ resolution: '2160p', fps: 60 })).toEqual({
      width: { ideal: 3840, max: 3840 },
      height: { ideal: 2160, max: 2160 },
      frameRate: { ideal: 60, max: 60 },
    })
  })

  it('scales bitrate with resolution and frame rate', () => {
    expect(screenEncoding({ resolution: '480p', fps: 30 })).toMatchObject({ maxBitrate: 2_000_000, maxFramerate: 30 })
    expect(screenEncoding({ resolution: '1080p', fps: 30 }).maxBitrate).toBe(8_000_000)
    expect(screenEncoding({ resolution: '1080p', fps: 60 })).toMatchObject({ maxBitrate: 12_000_000, maxFramerate: 60 })
    expect(screenEncoding({ resolution: '2160p', fps: 60 }).maxBitrate).toBe(37_500_000)
  })

  it('gives up frames for sharpness at 30 fps, and sharpness for frames at 60', () => {
    expect(screenEncoding({ resolution: '720p', fps: 30 }).degradation).toBe('maintain-resolution')
    expect(screenEncoding({ resolution: '720p', fps: 60 }).degradation).toBe('maintain-framerate')
  })

  it('validates stored presets', () => {
    expect(isScreenPreset({ resolution: '1440p', fps: 60 })).toBe(true)
    expect(isScreenPreset({ resolution: '8k', fps: 60 })).toBe(false)
    expect(isScreenPreset({ resolution: '720p', fps: 24 })).toBe(false)
    expect(isScreenPreset(null)).toBe(false)
    expect(isScreenPreset({ resolution: '720p', fps: 30, codec: 'av1' })).toBe(true)
    expect(isScreenPreset({ resolution: '720p', fps: 30, codec: 'hevc' })).toBe(false)
  })
})

describe('simulcast encodings', () => {
  it('sends three layers for 1080p and above', () => {
    expect(sendEncodings({ maxBitrate: 6_000_000, maxFramerate: 30 }, 1080)).toEqual([
      { rid: 'l', scaleResolutionDownBy: 3, maxBitrate: 600_000, maxFramerate: 30 },
      { rid: 'm', scaleResolutionDownBy: 1.5, maxBitrate: 4_000_000, maxFramerate: 30 },
      { rid: 'h', maxBitrate: 6_000_000, maxFramerate: 30 },
    ])
  })

  it('gives 60 fps layers more bitrate, never above the full one', () => {
    const [low, mid] = sendEncodings({ maxBitrate: 4_000_000, maxFramerate: 60 }, 2160)
    expect(low?.maxBitrate).toBe(900_000)
    expect(mid?.maxBitrate).toBe(4_000_000)
  })

  it('only adds layers clearly smaller than the video', () => {
    expect(sendEncodings({ maxBitrate: 3_000_000 }, 720).map((e) => e.rid)).toEqual(['l', 'h'])
    expect(sendEncodings({ maxBitrate: 1_500_000, maxFramerate: 30 }, 480)).toEqual([
      { maxBitrate: 1_500_000, maxFramerate: 30 },
    ])
    expect(sendEncodings({ maxBitrate: 1_500_000 }, undefined)).toEqual([{ maxBitrate: 1_500_000 }])
  })

  it('updates the full layer bitrate and every frame rate', () => {
    const current = sendEncodings({ maxBitrate: 6_000_000, maxFramerate: 30 }, 1080)
    expect(updateEncodings(current, { maxBitrate: 9_000_000, maxFramerate: 60 })).toEqual([
      { rid: 'l', scaleResolutionDownBy: 3, maxBitrate: 600_000, maxFramerate: 60 },
      { rid: 'm', scaleResolutionDownBy: 1.5, maxBitrate: 4_000_000, maxFramerate: 60 },
      { rid: 'h', maxBitrate: 9_000_000, maxFramerate: 60 },
    ])
    expect(updateEncodings([{ active: true }], { maxBitrate: 1 })).toEqual([{ active: true, maxBitrate: 1 }])
  })
})
