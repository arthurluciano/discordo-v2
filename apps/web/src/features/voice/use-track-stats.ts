import { useEffect, useState } from 'react'
import type { TrackName } from '@/lib/wire'
import { trackStats } from './call'

const STATS_INTERVAL_MS = 2_000

/** Polls the stats of a video in the call: one of ours, or with `userId` one we receive from them.
 * `parse` must be stable (a module's function): a new one starts over. */
export const useTrackStats = <S>(
  parse: (report: RTCStatsReport, previous: S | null) => S,
  name: TrackName,
  active: boolean,
  userId?: string,
): S | null => {
  const [stats, setStats] = useState<S | null>(null)

  useEffect(() => {
    if (!active) return

    let previous: S | null = null
    let stopped = false

    const poll = async () => {
      const report = await trackStats(name, userId).catch(() => null)
      if (stopped || !report) return

      previous = parse(report, previous)
      setStats(previous)
    }

    void poll()
    const timer = setInterval(() => void poll(), STATS_INTERVAL_MS)

    return () => {
      stopped = true
      clearInterval(timer)
      setStats(null)
    }
  }, [parse, name, active, userId])

  return active ? stats : null
}
