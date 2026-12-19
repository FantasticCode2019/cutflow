// The original editor tools keep their existing edit, undo and export paths.
// Each catalog entry links to the action that owns those semantics.
export type EditorTool = {
  title: string
  info: string
  effect?: string
  group: string
}
export const editorTools: Record<string, EditorTool> = {
  insert: {
    title: '导入图片或视频',
    group: '时间线',
    info: '选择视频或单帧静图并追加到主轨。静图默认 5 秒。',
  },
  join: {
    title: '拼接与交叠转场',
    group: '时间线',
    effect: 'transition',
    info: '将多个素材依次放入主轨，在切点之间设置转场样式和时长。',
  },
  speedramp: {
    title: '分段变速',
    group: '时间线',
    info: '对当前片段或选区设置速度。连续选择不同区间可设置多段恒定速度。',
  },
  broll: { title: '补充画面', group: '时间线', info: '用素材库视频覆盖主画面，保留主轨原声。' },
  caption: {
    title: '添加字幕',
    group: '时间线',
    info: '在选区添加字幕或从当前时间开始输入。整条转录和导入字幕可从逐字稿面板操作。',
  },
  silence: {
    title: '检测并剪除静音',
    group: '时间线',
    info: '本机分析视频原声并生成裁剪指令。可以在助手中逐段恢复。',
  },
  scenes: {
    title: '场景检索',
    group: '时间线',
    info: '检测切镜，定位、查找相似画面或将选中的镜头追加到主轨。',
  },
  color: {
    title: '基础调色',
    group: '编辑效果',
    effect: 'color',
    info: '调整亮度、对比度和饱和度，也可从效果面板导入 LUT。',
  },
  graphics: {
    title: '动态图形',
    group: '编辑效果',
    effect: 'graphic',
    info: '添加姓名条、倒计时、进度条等图形。',
  },
  denoise: {
    title: '视频降噪',
    group: '编辑效果',
    effect: 'denoise',
    info: '对当前画面执行空间与时间降噪。',
  },
  stabilize: {
    title: '镜头防抖',
    group: '编辑效果',
    effect: 'stabilize',
    info: '设置镜头防抖搜索半径，镜像填充边缘。',
  },
  overlay: {
    title: '画中画',
    group: '编辑效果',
    effect: 'pip',
    info: '在指定位置叠加画面。需要动画时可从素材库叠加到视频轨，编辑关键帧。',
  },
  redact: {
    title: '遮挡敏感信息',
    group: '编辑效果',
    effect: 'mosaic',
    info: '用马赛克或局部模糊处理指定区域。',
  },
  audio: {
    title: '音频处理',
    group: '编辑效果',
    effect: 'voice',
    info: '增强人声。效果面板还提供降噪、均衡、压缩与配乐闪避。',
  },
  multicam: {
    title: '多机位切换',
    group: '编辑效果',
    effect: 'camera',
    info: '选择副机位及素材入点，切换画面时沿用主轨声音。',
  },
  sync: {
    title: '按原声同步机位',
    group: '编辑效果',
    effect: 'camera',
    info: '打开多机位面板后选择另一段有共同原声的视频，再点击匹配原声并对齐。',
  },
  export: { title: '导出视频', group: '工程与导出', info: '调整成片尺寸、编码、帧率、画质和平台模板。' },
  batch: { title: '批量处理', group: '工程与导出', info: '按素材逐个导出，复用交付模板和适用的全片效果。' },
  render: { title: '转换工程', group: '工程与导出', info: '审阅转换检查，选择可编辑 JSON 或合成工程。' },
  waveform: { title: '音频波形视频', group: '工程与导出', info: '将最终混音的波形绘制在 16:9 视频底部。' },
}
