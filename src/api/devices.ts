import { tServe } from './index'
import type { ApiResponse } from './auth'

export interface DeviceListResponse {
  data: { _id: string; name: string; type: string; intro: string }[]
}

export function requestDeviceList() {
  return iotRequest<DeviceListResponse['data']>('device/list', 'GET')
}

export interface RelayState {
  sessionId: string
  seq: number
  relay: boolean
  source: 'boot' | 'button' | 'mqtt'
  uptime: number
  rssi: number
}

export type RelayCommand = { requestId: string } & (
  { action: 'get' } | { action: 'set'; relay: boolean; sessionId: string; expectedSeq: number }
)

export interface RelayReceipt {
  requestId: string
  status: 'pending' | 'success' | 'failed' | 'unknown'
}

export interface RelayDevice {
  deviceId: string
  model: string
  productionStatus: 'ready' | 'disabled' | 'pending'
  authVersion: number
  name: string
  firmware: string | null
  online: boolean
  fresh: boolean
  reportedAt: number | null
  state: RelayState | null
  commands: (RelayCommand & RelayReceipt & { createdAt: number; error: string | null })[]
}

export interface BindingCode {
  deviceId: string
  bindCode: string
  expiresAt: number | null
}

export interface FactoryDevice {
  deviceId: string
  model: string
  status: RelayDevice['productionStatus']
  tested: number
  bound: number
  credentialVersion: number
}

export type FactoryAction = 'provision' | 'release' | 'rotate' | 'disable' | 'reissue'
export type FactoryResult =
  | BindingCode
  | {
      deviceId: string
      password?: string
      host?: string
      port?: number
      tls?: true
      user?: string
      credentialVersion?: number
    }

interface MqttTicket {
  clientId: string
  password: string
  topic: string
}

function iotRequest<T>(path: string, method: API.Method, body?: object) {
  if (location.protocol !== 'https:' && !import.meta.env?.DEV) {
    throw new Error('请使用 HTTPS 访问设备服务')
  }
  return tServe<ApiResponse<T>>(`/iot/${path}`, method, body, { cache: 'no-store', timeout: 10000 })
}

async function iot<T>(path: string, method: API.Method, body?: object): Promise<T> {
  try {
    const response = await iotRequest<T>(path, method, body).sync
    if (!response.status) throw new Error(response.msg)
    return response.data
  } catch (error) {
    if (!(error instanceof Response)) throw error
    const result: ApiResponse<null> | null = await error.json().catch(() => null)
    throw Object.assign(new Error(result?.msg || `设备服务请求失败（${error.status}）`), {
      status: error.status
    })
  }
}

export const relayApi = {
  list: () => iot<RelayDevice[]>('devices', 'GET'),
  ticket: () => iot<MqttTicket>('mqtt-ticket', 'POST'),
  access: () => iot<{ factory: boolean; password: boolean }>('access', 'GET'),
  factory: () => iot<FactoryDevice[]>('admin/devices', 'GET'),
  maintain: (deviceId: string, action: FactoryAction) =>
    action === 'provision'
      ? iot<FactoryResult>('admin/devices/provision', 'POST', { deviceId })
      : iot<FactoryResult>(`admin/devices/${deviceId}/${action}`, 'POST'),
  bind: (deviceId: string, bindCode: string, name: string) =>
    iot<null>('devices/bind', 'POST', { deviceId, bindCode, name }),
  rename: (id: string, name: string) => iot<null>(`devices/${id}`, 'PATCH', { name }),
  verify: (id: string) => iot<{ url: string }>(`devices/${id}/reauth`, 'POST'),
  unbind: (id: string, transfer: boolean, verification: { password: string } | { proof: string }) =>
    iot<BindingCode | null>(`devices/${id}/unbind`, 'POST', { transfer, ...verification }),
  send: (id: string, command: RelayCommand) =>
    iot<RelayReceipt>(`devices/${id}/commands`, 'POST', command)
}
