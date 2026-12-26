import { randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, openSync, renameSync, writeSync } from 'node:fs'

export function atomicWriteFileSync(file, text, discard = undefined) {
  const tmp = file + '.tmp-' + process.pid + '-' + randomUUID()
  const removeTmp = () => {
    if (typeof discard !== 'function') return
    try { discard(tmp) } catch { }
  }
  const fd = openSync(tmp, 'wx', 0o600)
  try {
    writeSync(fd, text)
    try { fsyncSync(fd) } catch { }
  } catch (error) {
    try { closeSync(fd) } catch { }
    removeTmp()
    throw error
  }
  try {
    closeSync(fd)
  } catch { }
  try {
    renameSync(tmp, file)
  } catch (error) {
    removeTmp()
    throw error
  }
}
