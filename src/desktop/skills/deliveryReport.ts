import { writeFile } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { templates } from '../../core/delivery'
import { isFrameRate } from '../../core/encoding'
import type { SkillTask } from '../../core/skills/schema'
import { filmstrip } from '../media/assets'
import { ratio } from '../media/format'
import { describeLevels, describeTrack, measure, mediaFacts } from './mediaFacts'

type Row = { name: string; value: string; target?: string; ok?: boolean }
type FileCheck = { name: string; role: string; rows: Row[]; image?: string }

function escape(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

// No remote fonts, scripts, links, absolute paths, command lines, or original tags.
function html(title: string, notes: string, platform: string, files: FileCheck[]) {
  const parts = files.map((f) => {
    const picture = f.image ? '<img alt="八个时刻的居中截帧" src="' + f.image + '">' : '<p>未生成缩略图</p>'
    const table = f.rows
      .map((r) => {
        const mark = r.ok === undefined ? '' : r.ok ? '<span>通过</span>' : '<b>需核对</b>'
        return (
          '<tr><th>' +
          escape(r.name) +
          '</th><td>' +
          escape(r.value) +
          '</td><td>' +
          escape(r.target ?? '—') +
          '</td><td>' +
          mark +
          '</td></tr>'
        )
      })
      .join('')
    return (
      '<section><h2>' +
      f.role +
      '　' +
      escape(f.name) +
      '</h2>' +
      picture +
      '<table><thead><tr><th>检查项</th><th>实测</th><th>目标</th><th>结果</th></tr></thead><tbody>' +
      table +
      '</tbody></table></section>'
    )
  })
  return [
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8">',
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\">",
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<title>' + escape(title) + '</title>',
    '<style>body{max-width:1000px;margin:0 auto;padding:4vw;color:#18352e;background:#f1f5f3;font:15px/1.65 system-ui,sans-serif;overflow-wrap:anywhere}',
    'h1{font-size:26px;margin:4px auto}h2{font-size:18px;margin:0 0 16px}p{color:#4c625c;white-space:pre-wrap}',
    'section{background:white;border:1px solid #d9e1dc;border-radius:12px;padding:2.5%;margin:20px 0;break-inside:avoid}',
    'img,table{width:100%}table{border-collapse:collapse}td,th{text-align:left;padding:8px 4px;border-bottom:1px solid #e1e9e6}',
    'th,td:last-child{white-space:nowrap}b{color:#a84314}span{color:#146747}@media(max-width:600px){table{font-size:12px}}</style>',
    '<main><strong>Cutflow · ' + escape(platform) + '</strong><h1>' + escape(title) + '</h1>',
    '<p>根据本地导出模板和指定上限检查。响度取首条完整音轨，截图居中裁切。上传前请核对目标平台要求。</p>',
    ...(notes ? ['<p>' + escape(notes) + '</p>'] : []),
    ...parts,
    '</main></html>',
  ].join('\n')
}

export async function checkDelivery({ tool, inputs, params, signal, output }: SkillTask) {
  const template = templates[params.platform]
  const label = params.platform === 'current' ? '通用视频' : template.label
  const files: FileCheck[] = []
  const maxSeconds = Number(params.maxSeconds)
  const maxMiB = Number(params.maxMiB)
  for (const [i, a] of inputs.entries()) {
    const info = await mediaFacts(a.path, signal)
    const v = info.streams.find((t) => t.codec_type === 'video' && !t.disposition?.attached_pic)
    if (!v) throw Error('请选择含有画面的视频文件')
    const sound = info.streams.find((t) => t.codec_type === 'audio')
    const levels = sound ? await measure(a.path, signal) : undefined
    const duration = Number(info.format.duration) || a.duration
    const size = Number(info.format.size) / 1024 ** 2
    const aspect = ratio(template.ratio)
    const fps = Number(a.fps.toFixed(3))
    const rows: Row[] = [
      {
        name: '时长',
        value: duration.toFixed(3) + ' 秒',
        ...(maxSeconds ? { target: '≤ ' + maxSeconds + ' 秒', ok: duration <= maxSeconds } : {}),
      },
      {
        name: '文件大小',
        value: size.toFixed(2) + ' MiB',
        ...(maxMiB ? { target: '≤ ' + maxMiB + ' MiB', ok: size <= maxMiB } : {}),
      },
      {
        name: '显示画幅',
        value: a.width + ' × ' + a.height,
        ...(aspect ? { target: template.ratio, ok: Math.abs(a.width - a.height * aspect) <= 2 } : {}),
      },
      {
        name: '视频编码',
        value: describeTrack(v),
        target: 'H.264 或 HEVC，yuv420p',
        ok: ['h264', 'hevc'].includes(v.codec_name) && v.pix_fmt === 'yuv420p',
      },
      {
        name: '平均帧率',
        value: fps + ' fps',
        target: '24 至 60 整数或 23.976、29.97、59.94',
        ok: isFrameRate(fps),
      },
      {
        name: '音频编码',
        value: sound ? describeTrack(sound) : '无音轨',
        target: 'AAC · 48000 Hz',
        ok: sound?.codec_name === 'aac' && sound.sample_rate === '48000',
      },
      {
        name: '响度',
        value: describeLevels(levels),
        ...(template.lufs
          ? {
              target: template.lufs + ' ± 1 LUFS，真峰值 ≤ -1 dBTP',
              ok:
                !!levels &&
                Math.abs(levels.lufs - template.lufs) <= 1 &&
                Number.isFinite(levels.tp) &&
                levels.tp <= -1,
            }
          : {}),
      },
    ]
    const image = tool === 'report' ? await filmstrip(a.path, a.duration, dirname(output), signal) : undefined
    files.push({ name: basename(a.path), role: i === inputs.length - 1 ? '成片' : '原片', rows, image })
  }
  if (tool === 'report') {
    const page = html(String(params.title).trim() || '视频交付报告', String(params.notes), label, files)
    await writeFile(output, page, { flag: 'wx', signal })
    const n = files.at(-1)!.rows.filter((r) => r.ok === false).length
    return { message: '已生成 ' + label + ' 交付报告，成片有 ' + n + ' 项需核对' }
  }
  const results = files.map((f) =>
    [
      f.role + ' · ' + f.name,
      ...f.rows.map(
        (r) =>
          (r.ok === undefined ? '' : r.ok ? '通过 · ' : '需核对 · ') +
          r.name +
          '　' +
          r.value +
          (r.target ? '（目标 ' + r.target + '）' : ''),
      ),
    ].join('\n'),
  )
  return { message: 'Cutflow · ' + label + ' 模板\n' + results.join('\n\n') }
}
