// Runs the real backlog CLI, for those who have it and ask for it with
// --backlog; without that, store.ts keeps the tasks. Never through a shell:
// titles and descriptions come from Redmine, and no shell should read them.
//
// On Windows npm installs `backlog` as `backlog.cmd`, which Node cannot start
// without a shell. The shim only runs a script with Node, so this reads which
// one and runs it directly.

import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

/** The script an npm, pnpm or yarn `.cmd` shim starts, as an absolute path. */
export function shimTarget(shim: string, text: string, paths: Pick<typeof path, 'dirname' | 'resolve'> = path): string | undefined {
  const match = /"%(?:~dp0|dp0%)\\?([^"%]+\.[cm]?js)"/i.exec(text)
  return match ? paths.resolve(paths.dirname(shim), match[1] as string) : undefined
}

/** How to start one file: itself, or Node with the script it stands for. */
export function startsFor(file: string): string[] | undefined {
  if (/\.[cm]?js$/i.test(file)) return [process.execPath, file]
  if (!/\.(cmd|bat)$/i.test(file)) return [file]
  try {
    const script = shimTarget(file, readFileSync(file, 'utf8'))
    return script && existsSync(script) ? [process.execPath, script] : undefined
  } catch {
    return undefined
  }
}

export type Run = { ok: boolean; stdout: string; stderr: string }

export function run(command: string[], timeoutMs = 120_000): Promise<Run> {
  return new Promise(done => {
    let stdout = ''
    let stderr = ''
    try {
      const child = spawn(command[0] as string, command.slice(1), {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
      // Not spawn's own timeout: that one goes on, holding the process, when
      // the program was not there to start.
      const timer = setTimeout(() => child.kill(), timeoutMs)
      child.stdout.setEncoding('utf8').on('data', text => (stdout += text))
      child.stderr.setEncoding('utf8').on('data', text => (stderr += text))
      child.on('error', error => {
        clearTimeout(timer)
        done({ ok: false, stdout, stderr: stderr || String(error) })
      })
      child.on('close', code => {
        clearTimeout(timer)
        done({ ok: code === 0, stdout, stderr: stderr || (code === 0 ? '' : stdout) })
      })
    } catch (error) {
      // An argument the system will not take (too long, a NUL in it).
      done({ ok: false, stdout, stderr: String(error) })
    }
  })
}
