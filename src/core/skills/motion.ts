import { choice, color, num, type SkillDefinition } from './schema'

const single = { group: '时间与播放', minInputs: 1, maxInputs: 1, output: 'video' } as const
const fps = num('输出帧率', 30, 1, 60, 0.001)

export const motionSkills: Record<string, SkillDefinition> = {
  freeze: {
    ...single,
    title: '画面定格',
    info: '在素材指定时刻插入静音定格，后续画面与声音一起顺延。选择片尾时仅延长最后一帧。',
    fields: {
      mode: choice('定格位置', { insert: '指定时刻', extend: '片尾' }, 'insert'),
      at: num('素材时间（秒）', 0, 0, 86400, 0.001),
      hold: num('定格时长（秒）', 2, 0.001, 600, 0.001),
    },
  },
  reverse: {
    ...single,
    title: '视频倒放',
    info: '按相反顺序播放整段素材，最多 120 秒。分段处理需要临时磁盘空间。可同步倒放原声或去掉声音。',
    fields: {
      audio: choice('原声', { reverse: '同步倒放', mute: '去掉原声' }, 'reverse'),
    },
  },
  pad: {
    ...single,
    title: '片头片尾补黑',
    info: '延长视频，在片头或片尾插入纯色画面。有原声时自动补入等长静音。',
    fields: {
      start: num('片头（秒）', 1, 0, 600, 0.001),
      end: num('片尾（秒）', 1, 0, 600, 0.001),
      color: color('填充颜色', '#000000'),
    },
  },
  background: {
    group: '画面合成',
    title: '生成背景',
    info: '生成无声背景视频，尺寸为偶数，最多 4096 × 2160 像素或等量竖屏。渐变角度 0° 向右，90° 向下。',
    minInputs: 0,
    maxInputs: 0,
    output: 'video',
    fields: {
      mode: choice('背景类型', { solid: '纯色', gradient: '线性渐变' }, 'solid'),
      color: color('起始颜色'),
      color2: color('渐变终点颜色', '#63cdb2'),
      angle: num('渐变角度（度）', 0, -360, 360, 0.1),
      width: num('宽度（像素）', 1280, 16, 4096, 2),
      height: num('高度（像素）', 720, 16, 4096, 2),
      duration: num('时长（秒）', 5, 0.01, 600, 0.01),
      fps,
    },
  },
  grid: {
    group: '画面合成',
    title: '多画面网格',
    info: '按选择顺序从左到右逐行填满 2 至 9 个格子。至少选择一个视频。长片模式在短片末尾定格并补静音。',
    minInputs: 2,
    maxInputs: 9,
    allowStill: true,
    output: 'video',
    fields: {
      cols: num('列数', 2, 1, 9),
      rows: num('行数', 1, 1, 9),
      cellWidth: num('单格宽度（像素）', 640, 16, 4096, 2),
      cellHeight: num('单格高度（像素）', 360, 16, 4096, 2),
      gap: num('格间距（像素）', 0, 0, 256, 2),
      color: color('留边与间隔颜色', '#000000'),
      duration: choice('网格时长', { shortest: '按最短视频', longest: '按最长视频' }, 'shortest'),
      audioFrom: num('原声素材序号（1 起，0 静音）', 0, 0, 9),
      fps,
    },
  },
}
