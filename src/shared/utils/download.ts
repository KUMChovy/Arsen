import { Capacitor, registerPlugin } from '@capacitor/core'

type NativeDownloadPlugin = {
  saveFile(input: { filename: string; mimeType: string; content: string }): Promise<{ saved: boolean }>
}

const nativeDownload = registerPlugin<NativeDownloadPlugin>('ArsenDownload')

export function downloadJson(filename: string, data: unknown) {
  return downloadText(filename, JSON.stringify(data, null, 2), 'application/json;charset=utf-8')
}

export async function downloadText(filename: string, content: string, type: string) {
  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
    const result = await nativeDownload.saveFile({ filename, mimeType: type.split(';', 1)[0] ?? type, content })
    if (!result.saved) throw new Error('Descarga cancelada')
    return
  }

  const blob = new Blob([content], { type })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.rel = 'noopener'
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 0)
}
