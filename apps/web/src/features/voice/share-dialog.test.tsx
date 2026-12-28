import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ShareDialog } from './share-dialog'

const fakeTrack = () => ({
  kind: 'video',
  stop: vi.fn(),
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  applyConstraints: vi.fn(async () => {}),
  getSettings: () => ({ displaySurface: 'window' }),
})

afterEach(() => vi.unstubAllGlobals())

describe('ShareDialog', () => {
  it('opens the browser picker on the chosen kind of source, previews it, and drops it when closed', async () => {
    const track = fakeTrack()
    const getDisplayMedia = vi.fn(async () => ({ getVideoTracks: () => [track], getAudioTracks: () => [] }))
    vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getDisplayMedia } })
    vi.stubGlobal('MediaStream', class {})
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )

    const { rerender } = render(<ShareDialog open onOpenChange={() => {}} />)
    expect(screen.queryByRole('button', { name: 'Transmitir' })).toBeNull() // nothing to share yet

    await userEvent.click(screen.getByRole('button', { name: /Janela/ }))

    expect(getDisplayMedia).toHaveBeenCalledWith(
      // By default only the shared window's own sound: other programs stay out of the stream.
      expect.objectContaining({
        video: expect.objectContaining({ displaySurface: 'window' }),
        systemAudio: 'exclude',
        windowAudio: 'window',
      }),
    )
    expect(screen.getByText(/Só você está vendo/)).toBeInTheDocument()
    expect(screen.getByText('Sem som')).toBeInTheDocument() // the browser gave no audio track
    expect(screen.getByRole('button', { name: 'Transmitir' })).toBeEnabled()

    // Changing one's mind keeps the preview until another source is picked.
    await userEvent.click(screen.getByRole('button', { name: 'Trocar fonte' }))
    expect(screen.getByRole('button', { name: /Tela inteira/ })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Voltar' }))
    expect(track.stop).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Transmitir' })).toBeEnabled()

    rerender(<ShareDialog open={false} onOpenChange={() => {}} />)
    expect(track.stop).toHaveBeenCalled()
  })

  it('stops a source picked after the dialog was closed', async () => {
    const track = fakeTrack()
    let choose = () => {}
    const getDisplayMedia = () =>
      new Promise((resolve) => {
        choose = () => resolve({ getVideoTracks: () => [track], getAudioTracks: () => [] })
      })
    vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getDisplayMedia } })

    const { rerender } = render(<ShareDialog open onOpenChange={() => {}} />)
    await userEvent.click(screen.getByRole('button', { name: /Janela/ }))
    rerender(<ShareDialog open={false} onOpenChange={() => {}} />)
    choose()

    await waitFor(() => expect(track.stop).toHaveBeenCalled())
  })
})
