// Inject the platform implementation only after Electron is ready.
// A ciphertext copied to another endpoint or service must never authorize it.
export type Vault = {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
}
export function seal(vault: Vault, target: string, key: string) {
  try {
    if (!vault.isEncryptionAvailable()) throw Error()
    const token = vault.encryptString(JSON.stringify([target, key])).toString('base64')
    if (unseal(vault, target, token) !== key) throw Error()
    return token
  } catch {
    throw Error('系统密钥存储不可用，未保存。请先解锁钥匙串。')
  }
}
export function unseal(vault: Vault, target: string, token: string) {
  try {
    if (!vault.isEncryptionAvailable() || token.length > 32768) throw Error()
    const [bound, key] = JSON.parse(vault.decryptString(Buffer.from(token, 'base64')))
    if (bound !== target || typeof key !== 'string' || !key) throw Error()
    return key
  } catch {
    throw Error('无法读取此地址的已存密钥，请解锁钥匙串或重新填写。')
  }
}
