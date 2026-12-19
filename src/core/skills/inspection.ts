import { templates } from '../delivery'
import { choice, num, text, type SkillDefinition } from './schema'

const single = { group: '分析与交付', minInputs: 1, maxInputs: 1, output: 'analysis' } as const
const target = {
  platform: choice(
    '交付模板',
    Object.fromEntries(
      Object.entries(templates).map(([id, spec]) => [id, id === 'current' ? '通用视频' : spec.label]),
    ),
    'youtube',
  ),
  maxSeconds: num('时长上限（秒，0 不限）', 0, 0, 86400, 0.01),
  maxMiB: num('文件上限（MiB，0 不限）', 0, 0, 100000, 0.1),
}
export const inspectionSkills: Record<string, SkillDefinition> = {
  metadata: {
    ...single,
    title: '写入标签和章节',
    output: 'video',
    info: '复制原有媒体流到新 MP4，不重新编码。空白标签保持原值。章节每行一个起始时间和名称，如「0:00 开场」。请从 0 开始，按时间递增。',
    fields: {
      title: text('标题'),
      artist: text('艺术家'),
      album: text('专辑'),
      genre: text('流派'),
      date: text('日期'),
      comment: text('备注', '', 1000),
      chapters: text('新章节（留空保留原章节）', '', 16000, true),
      clear: choice('原章节处理', { keep: '保留，填写新章节则替换', remove: '移除全部章节' }, 'keep'),
    },
  },
  report: {
    ...single,
    title: '交付报告',
    maxInputs: 2,
    output: 'html',
    info: '选一个成片，或按原片、成片顺序选两个视频。输出离线 HTML，内含文件名、截帧、首条音轨响度和模板对照。请核对内容再分享。',
    fields: { title: text('报告标题', '视频交付报告'), ...target, notes: text('交付说明', '', 2000, true) },
  },
  verify: {
    ...single,
    title: '工具链验证',
    info: '抽取视频开头，检查媒体流、片段复制、转码、画幅适配、导出回读与解码。完整模式另测缩略图、响度和静音检测。测试文件自动清理。',
    fields: {
      seconds: num('验证片段（秒）', 3, 1, 30),
      mode: choice('检查范围', { full: '完整检查', quick: '快速检查' }, 'full'),
    },
  },
  probe: {
    ...single,
    title: '查看媒体信息',
    allowAudio: true,
    info: '查看容器、各轨编码、色彩、标签和章节信息。可读取视频开头 300 个数据包的关键帧位置。',
    fields: { keyframes: choice('关键帧时间', { show: '显示', hide: '跳过' }, 'show') },
  },
  check: {
    ...single,
    title: '交付规格检查',
    maxInputs: 2,
    info: '按 Cutflow 模板检查画幅、编码、帧率、响度与自定上限。可选两个视频分别检查。平台最终接收条件以发布时为准。',
    fields: target,
  },
  loudness: {
    ...single,
    title: '测量响度',
    allowAudio: true,
    info: '扫描首条完整音轨，报告整体响度、真峰值和响度范围。仅分析，不更改音频。',
    fields: {
      lufs: num('目标响度（LUFS）', -14, -36, -5, 0.1),
      tp: num('真峰值上限（dBTP）', -1, -9, 0, 0.1),
    },
  },
}
