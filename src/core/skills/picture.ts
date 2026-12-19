import { choice, num, type SkillDefinition } from './schema'

export const previewTools = new Set(['crop', 'fit', 'deinterlace', 'straighten', 'sphere'])
const frame = {
  width: num('输出宽度（像素）', 1280, 16, 4096, 2),
  height: num('输出高度（像素）', 720, 16, 4096, 2),
}
const picture = { group: '画面处理', minInputs: 1, maxInputs: 1, output: 'video' } as const

export const pictureSkills: Record<string, SkillDefinition> = {
  cut: {
    ...picture,
    group: '时间与播放',
    title: '截取原片',
    info: '按原片时间截取视频和第一条音轨。关键帧复制可免重编码，起点和终点可能保留额外内容。剪除敏感内容时请使用精确模式并核对成片。',
    fields: {
      start: num('起点（秒）', 0, 0, 86400, 0.001),
      end: num('终点（秒，0 到片尾）', 0, 0, 86400, 0.001),
      mode: choice('剪切方式', { accurate: '精确重编码', copy: '关键帧复制' }, 'accurate'),
    },
  },
  cropdetect: {
    ...picture,
    title: '检测黑边',
    output: 'analysis',
    info: '分段取样，合并有效画面边界。确认建议矩形后可转到指定区域裁切。',
    fields: {
      samples: num('采样段数', 5, 1, 30),
      seconds: num('总采样时长（秒）', 10, 1, 120, 0.1),
      limit: num('黑色阈值（0–255）', 24, 0, 254),
    },
  },
  crop: {
    ...picture,
    title: '指定区域裁切',
    info: '按原片显示方向的像素裁切。左上角为原点，宽高使用偶数。保留所选区域的比例。',
    fields: {
      x: num('起点 X', 0, 0, 16384),
      y: num('起点 Y', 0, 0, 16384),
      width: num('裁切宽度', 320, 2, 16384, 2),
      height: num('裁切高度', 180, 2, 16384, 2),
    },
  },
  fit: {
    ...picture,
    title: '画幅适配',
    info: '按指定尺寸重新构图，保留原声。',
    fields: {
      mode: choice(
        '适配方式',
        { blur: '模糊背景', contain: '完整画面 · 留黑', cover: '填满画面 · 居中裁切' },
        'blur',
      ),
      ...frame,
    },
  },
  straighten: {
    ...picture,
    title: '水平校正',
    info: '正值顺时针，负值逆时针。放大模式保持画幅并裁掉旋转产生的黑边。',
    fields: {
      degrees: num('旋转角度（度）', 2.5, -180, 180, 0.1),
      fit: choice('边缘处理', { zoom: '放大去黑边', black: '保留黑边' }, 'zoom'),
    },
  },
  deinterlace: {
    ...picture,
    title: '去隔行',
    info: '用 YADIF 处理梳齿。场模式按每个场生成一帧，通常得到双倍帧率。',
    fields: {
      mode: choice('输出时序', { send_frame: '每帧', send_field: '每场' }, 'send_frame'),
      parity: choice('场序', { auto: '自动', tff: '顶场优先', bff: '底场优先' }, 'auto'),
      interlaced: choice('处理范围', { all: '全部帧', interlaced: '仅标记为隔行的帧' }, 'all'),
    },
  },
  sphere: {
    ...picture,
    title: '全景转平面',
    info: '把等距柱状 360° 视频投影为平面视角，角度以度为单位。',
    fields: {
      yaw: num('水平朝向', 0, -180, 180, 0.1),
      pitch: num('俯仰', 0, -90, 90, 0.1),
      roll: num('滚转', 0, -180, 180, 0.1),
      fov: num('水平视场角', 90, 10, 170, 0.1),
      ...frame,
    },
  },
  sequence: {
    ...picture,
    title: '图片序列转视频',
    group: '画面合成',
    minInputs: 0,
    maxInputs: 1000,
    allowStill: true,
    info: '选择同尺寸、同格式的 PNG、JPEG 或 WebP 静图，每张占一帧。不指定素材库图片时可直接多选本地文件。',
    fields: {
      fps: num('帧率（帧/秒）', 24, 1, 120, 0.001),
      order: choice('图片顺序', { name: '按文件名中的数字', manual: '按列表顺序' }, 'name'),
    },
  },
  proxy: {
    ...picture,
    title: '生成代理视频',
    group: '分析与交付',
    info: '导出独立 H.264 代理，按原片比例缩小，短关键帧间隔方便定位。原工程仍使用原片导出。',
    fields: {
      width: num('最长边（像素）', 1280, 64, 3840, 2),
      fps: num('最高帧率', 30, 1, 60, 0.001),
      crf: num('压缩系数（越小越清晰）', 24, 14, 36),
    },
  },
  look: {
    ...picture,
    title: '生成缩略图联系表',
    group: '分析与交付',
    output: 'png',
    info: '按时间均匀抽帧，等比例适配到指定行列，输出一张 PNG 图片。',
    fields: {
      cols: num('列数', 4, 1, 8),
      rows: num('行数', 3, 1, 8),
      width: num('单格宽度', 240, 64, 640, 2),
      height: num('单格高度', 136, 36, 640, 2),
    },
  },
  loop: {
    ...picture,
    title: '循环播放',
    group: '时间与播放',
    info: '重复完整原片，按指定次数输出新视频，保留原声。',
    fields: { times: num('总播放次数', 2, 2, 100) },
  },
}
