import { useEffect, useMemo, useState } from 'react'
import '@fontsource-variable/archivo/wdth.css'
import { devices } from './devices'
import { ios } from './ios'
import { guardNav, type Route } from './route'
import { TopBar } from './components/TopBar'
import { VoiceCaption } from './components/VoiceCaption'
import { MiniIdle, useMini } from './components/MiniRide'
import { HomeScreen } from './screens/HomeScreen'
import { SettingsScreen } from './screens/SettingsScreen'
import { WorkoutsScreen } from './screens/WorkoutsScreen'
import { BuilderScreen } from './screens/BuilderScreen'
import { RideScreen } from './screens/RideScreen'
import { HistoryScreen } from './screens/HistoryScreen'
import { RideDetailScreen } from './screens/RideDetailScreen'
import { ProgressScreen } from './screens/ProgressScreen'
import { AchievementsScreen } from './screens/AchievementsScreen'

export function App() {
  const [route, setRoute] = useState<Route>({ name: 'home' })
  const nav = useMemo(() => guardNav(setRoute), [])
  const mini = useMini()

  useEffect(() => {
    devices.connectStored().catch((e) => console.error('connectStored', e))
    // iOS may have reloaded the UI in the background while the ride went on
    ios?.currentRide().then((r) => {
      if (r?.mode === 'planned') setRoute({ name: 'ride', mode: 'planned', workoutId: r.workoutId! })
      else if (r) setRoute({ name: 'ride', mode: r.mode })
    }).catch((e) => console.error('currentRide', e))
  }, [])

  // The ride screen owns the whole window (and renders its own slim bar for the summary)
  if (route.name === 'ride') {
    return (
      <>
        <RideScreen nav={nav} mode={route.mode} workoutId={route.mode === 'planned' ? route.workoutId : null} />
        {!mini && <VoiceCaption />}
      </>
    )
  }

  const screen = (() => {
    switch (route.name) {
      case 'settings': return <SettingsScreen nav={nav} />
      case 'workouts': return <WorkoutsScreen nav={nav} />
      case 'builder': return <BuilderScreen nav={nav} workoutId={route.workoutId} />
      case 'history': return <HistoryScreen nav={nav} />
      case 'rideDetail': return <RideDetailScreen nav={nav} rideId={route.rideId} />
      case 'progress': return <ProgressScreen nav={nav} />
      case 'achievements': return <AchievementsScreen nav={nav} />
      case 'home': return <HomeScreen nav={nav} />
    }
  })()

  return (
    <>
      <TopBar route={route} nav={nav} />
      {screen}
      {mini ? <MiniIdle /> : <VoiceCaption />}
    </>
  )
}
