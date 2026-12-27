// The app-wide DeviceManager: native on iOS, simulated when api.fakeDevices, Web Bluetooth otherwise.
import { createFakeManager } from '../../../core/devices/fake'
import type { DeviceManager } from '../../../core/devices/types'
import { api } from '../api'
import { ios } from '../ios'
import { createBluetoothManager } from './bluetooth'

function createFake() {
  const fake = createFakeManager(Number(new URLSearchParams(location.search).get('tick')) || 1000) // ?tick= fast-forwards rides
  window.addEventListener('keydown', (e) => {
    if (e.key === 'F8') fake.togglePedaling()
    if (e.key === 'F9') fake.toggleGrinding()
  })
  return fake
}

export const devices: DeviceManager = ios?.devices ?? (api.fakeDevices ? createFake() : createBluetoothManager())

export type * from '../../../core/devices/types'
