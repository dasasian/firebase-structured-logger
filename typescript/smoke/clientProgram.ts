/** What every program that runs a real client is given, and what it gives back. */

import type { ClientName, ClientRun, ReceiverName } from './checks.js'

export interface Destination {
  receiver: ReceiverName
  url: string
  token?: string
}

export interface ClientSettings {
  base: string
  appId: string
  releaseId: string
  /** Variables for the build of the Android app, such as those that make it upload its R8 map. */
  androidBuildEnv?: Record<string, string>
}

export interface FinishedClient {
  run: ClientRun
  exitCode: number
  output: string
}

/** Why a client was not run on this machine, or what went wrong before it could run. */
export interface ClientProblem {
  client: ClientName
  notRun?: string
  failure?: string
}

export function scrubbed(text: string, destination: Destination): string {
  const secrets: Array<[string, string]> = [
    [destination.url, '<url>'],
    [new URL(destination.url).host, '<host>'],
    ...(destination.token ? [[destination.token, '<token>'] as [string, string]] : []),
  ]
  return secrets.reduce((scrubbing, [secret, name]) => scrubbing.split(secret).join(name), text)
}

export function whatTheBuildPrinted(err: unknown): string {
  const failed = err as { stdout?: string; stderr?: string }
  return `${failed.stdout ?? ''}${failed.stderr ?? ''}`.slice(-4_000)
}
